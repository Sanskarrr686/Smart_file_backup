from fastapi import APIRouter, Header, HTTPException
from fastapi.responses import Response
from pydantic import BaseModel

from app.chunking.fixed import fixed_size_chunks
from app.dedup.engine import (
    DeduplicationEngine,
    IndexVersionMismatchError,
)
from app.index.hashmap_index import HashMapIndex
from app.hashing.hasher import Hasher
from app.api.contracts import success_envelope
from app.services.minio_processing import deduplicate_minio_object, reconstruct_minio_backup
from app.services.minio_store import MinioConfigurationError, MinioStore


router = APIRouter(
    prefix="/api/v1/dedup",
    tags=["Deduplication"],
)


dedup_results: dict[str, dict] = {}


class DedupRequest(BaseModel):
    file_id: str
    backup_id: str | None = None
    version_id: str | None = None
    version: int = 1
    file_path: str | None = None
    chunk_hashes: list[str] | None = None
    storage: dict[str, str] | None = None
    chunk_size: int = 4096
    expected_index_version: str | None = None
    previous_version_reference: str | None = None
    optimization_metric: str = "minimize_delta"
    hash_algorithm: str = "sha256"


# Create the index once while the server is running.
# This allows duplicate chunks to be detected across requests.
index = HashMapIndex()

dedup_engine = DeduplicationEngine(index)


@router.post("/")
@router.post("/compute")
def deduplicate_file(
    request: DedupRequest,
    x_correlation_id: str | None = Header(default=None),
):
    try:
        if request.optimization_metric not in {
            "minimize_delta",
            "maximize_compression",
            "balanced",
        }:
            raise ValueError("unsupported optimization_metric")

        hasher = Hasher(request.hash_algorithm)

        if request.storage is not None:
            if not request.backup_id or not request.version_id:
                raise ValueError(
                    "backup_id and version_id are required with storage"
                )

            provider = str(request.storage.get("provider", "")).strip().lower()
            normalized_provider = {
                "minio": "minio",
                "backblaze-b2": "backblaze-b2",
                "backblaze_b2": "backblaze-b2",
                "b2": "backblaze-b2",
                "s3": "backblaze-b2",
            }.get(provider, provider)

            if normalized_provider not in {"minio", "backblaze-b2"}:
                raise ValueError(
                    "storage.provider must be 'minio' or 'backblaze-b2'"
                )

            bucket = request.storage.get("bucket", "").strip()
            object_name = request.storage.get("key", "").strip()
            if not bucket or not object_name:
                raise ValueError(
                    "storage.bucket and storage.key are required"
                )
            store = MinioStore.from_env()
            if bucket != store.default_bucket:
                raise ValueError(
                    "storage.bucket must match configured storage bucket"
                )
            result_data, manifest = deduplicate_minio_object(
                store=store,
                bucket=bucket,
                object_name=object_name,
                backup_id=request.backup_id,
                file_id=request.file_id,
                version_id=request.version_id,
                chunk_size=request.chunk_size,
                hash_algorithm=request.hash_algorithm,
                storage_provider=normalized_provider,
            )
            store.save_manifest(manifest)
            store.save_result(result_data)
            dedup_results[result_data["dedup_result_id"]] = result_data
            return success_envelope(result_data, x_correlation_id)

        if request.file_path:
            chunks = fixed_size_chunks(
                request.file_path,
                request.chunk_size,
            )
            for chunk in chunks:
                chunk["hash"] = hasher.hash(chunk["data"])
        elif request.chunk_hashes:
            chunks = [
                {
                    "chunk_id": f"C{idx + 1:03d}",
                    "hash": chash,
                    "size": request.chunk_size,
                }
                for idx, chash in enumerate(request.chunk_hashes)
            ]
        else:
            raise ValueError("Either file_path or chunk_hashes must be provided")

        # Run deduplication
        result = dedup_engine.compute(
            file_id=request.file_id,
            version=request.version,
            chunks=chunks,
            algorithm=request.hash_algorithm,
            expected_index_version=request.expected_index_version,
            previous_version_reference=request.previous_version_reference,
            optimization_metric=request.optimization_metric,
        )

        result_data = result.model_dump()
        result_data["previous_version_reference"] = request.previous_version_reference
        result_data["optimization_metric"] = request.optimization_metric
        dedup_results[result.dedup_result_id] = result_data
        return success_envelope(result_data, x_correlation_id)

    except IndexVersionMismatchError as exc:
        raise HTTPException(
            status_code=409,
            detail=str(exc),
        )

    except MinioConfigurationError as exc:
        raise HTTPException(status_code=503, detail=str(exc))

    except (FileNotFoundError, ValueError, TypeError) as exc:
        raise HTTPException(
            status_code=400,
            detail=str(exc),
        )


@router.get("/{result_id}")
def get_dedup_result(
    result_id: str,
    x_correlation_id: str | None = Header(default=None),
):
    result = dedup_results.get(result_id)
    if result is None:
        try:
            store = MinioStore.optional_from_env()
        except MinioConfigurationError as exc:
            raise HTTPException(status_code=503, detail=str(exc))
        if store is not None:
            result = store.get_result(result_id)
    if result is None:
        raise HTTPException(status_code=404, detail="Deduplication result not found")

    return success_envelope(result, x_correlation_id)


@router.get("/backup/{backup_id}")
def get_backup_dedup_metrics(
    backup_id: str,
    x_correlation_id: str | None = Header(default=None),
):
    """Return metrics from the durable manifest when the caller lacks a result ID."""
    try:
        store = MinioStore.optional_from_env()
        manifests = store.get_manifests(backup_id) if store is not None else []
    except MinioConfigurationError as exc:
        raise HTTPException(status_code=503, detail=str(exc))
    if not manifests:
        raise HTTPException(status_code=404, detail="Deduplication manifest not found")

    # A backup identifies one file/version in the Team C integration contract.
    manifest = manifests[-1]
    total_chunks = int(manifest.get("total_chunks", 0))
    unique_chunks = len({
        (str(chunk.get("bucket", "")), str(chunk.get("object_key", "")))
        for chunk in manifest.get("chunks", [])
    })
    result = {
        "backup_id": backup_id,
        "dedup_result_id": manifest.get("dedup_result_id"),
        "total_chunks": total_chunks,
        "unique_chunks": unique_chunks,
        "duplicate_chunks": max(0, total_chunks - unique_chunks),
        "original_size": int(manifest.get("original_size", 0)),
        "savings_ratio": (
            max(0, total_chunks - unique_chunks) / total_chunks
            if total_chunks else 0.0
        ),
        "source": "manifest",
    }
    return success_envelope(result, x_correlation_id)


@router.get("/backup/{backup_id}/restore")
def restore_backup_from_chunks(
    backup_id: str,
    version_id: str | None = None,
    x_correlation_id: str | None = Header(default=None),
):
    try:
        store = MinioStore.from_env()
        content, manifest = reconstruct_minio_backup(
            store,
            backup_id,
            version_id,
        )
        return Response(
            content=content,
            media_type="application/octet-stream",
            headers={
                "X-Correlation-ID": x_correlation_id or "",
                "X-Backup-ID": str(backup_id),
                "X-Version-ID": str(manifest["version_id"]),
                "X-Chunk-Count": str(len(manifest.get("chunks", []))),
                "X-Content-SHA256": Hasher("sha256").hash(content),
            },
        )
    except MinioConfigurationError as exc:
        raise HTTPException(status_code=503, detail=str(exc))
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except (KeyError, TypeError, ValueError) as exc:
        raise HTTPException(status_code=409, detail=str(exc))
