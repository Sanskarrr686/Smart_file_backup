# Smart File Backup System — Team B

Team B provides the **Deduplication and Integrity Engine** for the Smart File Backup System.

Team B owns:
- Fixed-size and content-defined chunking
- SHA-256 hashing
- Duplicate chunk detection
- Deduplication ratios
- Merkle tree integrity verification
- Chunk index metrics
- Shared-storage processing for backup objects

## 1. Technology Stack

- Python 3.11+
- FastAPI
- Uvicorn
- Pydantic
- Pytest
- Optional MinIO or S3-compatible shared storage

## 2. Project Structure

```text
app/
├── api/               # FastAPI routes
├── chunking/          # Fixed-size and content-defined chunking
├── dedup/             # Deduplication engine
├── hashing/           # SHA-256 hashing
├── index/             # HashMap, AVL and Red-Black chunk indexes
├── merkle/            # Merkle tree implementation
├── models/            # Request and response models
├── services/          # Deduplication, integrity and storage services
└── main.py            # FastAPI application
tests/
```

## 3. Installation

Create and activate a virtual environment:

```powershell
python -m venv .venv
.\\.venv\\Scripts\\Activate.ps1
```

Install the Python dependencies:

```powershell
python -m pip install --upgrade pip
pip install -r requirements-dev.txt
```

## 4. Start the Team B API

Run the API from the repository root:

```powershell
uvicorn app.main:app --host 0.0.0.0 --port 8000 --reload
```

Open:

- API documentation: `http://localhost:8000/docs`
- Root: `http://localhost:8000/`
- Health check: `http://localhost:8000/health`
- Readiness check: `http://localhost:8000/ready`

To expose the API to Team D and Team C on the local network, use Team B's LAN IP:

```text
http://<TEAM_B_IP>:8000
```

Do not use `localhost` for requests sent from another PC.

## 5. Team B API Routes

All protected API responses include `X-Correlation-ID` and `X-API-Version: v1`.

### Health

| Method | Route | Purpose |
|---|---|---|
| GET | `/health` | Service health |
| GET | `/ready` | Service readiness |

### Chunking

| Method | Route | Purpose |
|---|---|---|
| POST | `/api/v1/chunks/` | Chunk a local file and calculate hashes |
| GET | `/api/v1/chunks/index` | Retrieve the chunk index |

Example:

```json
{
  "file_path": "D:\\\\Team_B_deduplication_integrity\\\\data\\\\mock-storage\\\\backup-files\\\\files\\\\budget.xlsx",
  "file_id": "f_001",
  "version_ref": "v1",
  "method": "fixed",
  "chunk_size": 4096,
  "hash_algorithm": "sha256"
}
```

```powershell
Invoke-RestMethod -Method Post `
  -Uri "http://localhost:8000/api/v1/chunks/" `
  -ContentType "application/json" `
  -Body '{"file_path":"D:\\Team_B_deduplication_integrity\\data\\mock-storage\\backup-files\\files\\budget.xlsx","file_id":"f_001","method":"fixed","chunk_size":4096,"hash_algorithm":"sha256"}'
```

### Deduplication

| Method | Route | Purpose |
|---|---|---|
| POST | `/api/v1/dedup/compute` | Compute a deduplication result |
| GET | `/api/v1/dedup/{dedup_result_id}` | Retrieve a saved result |

Example using chunk hashes:

```powershell
$body = @{
  file_id = "f_001"
  backup_id = "bkp_55"
  version_id = "v1"
  version = 1
  chunk_hashes = @(
    "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
  )
  chunk_size = 4096
  hash_algorithm = "sha256"
} | ConvertTo-Json

Invoke-RestMethod -Method Post `
  -Uri "http://localhost:8000/api/v1/dedup/compute" `
  -ContentType "application/json" `
  -Headers @{ "X-Correlation-ID" = "team-d-test-001" } `
  -Body $body
```

The response includes fields such as:

```json
{
  "dedup_result_id": "dedup_x",
  "file_id": "f_001",
  "total_chunks": 2,
  "unique_chunks": 2,
  "duplicate_chunks": 0,
  "savings_ratio": 0.0,
  "merkle_root": "<64-character SHA-256 Merkle root>"
}
```

### Integrity Verification

| Method | Route | Purpose |
|---|---|---|
| POST | `/api/v1/integrity/verify` | Verify a backup or calculate verification from chunk hashes |
| GET | `/api/v1/integrity/{backup_id}` | Retrieve a saved integrity result |

Verify an existing backup:

```powershell
$body = @{ backup_id = "bkp_55" } | ConvertTo-Json

Invoke-RestMethod -Method Post `
  -Uri "http://localhost:8000/api/v1/integrity/verify" `
  -ContentType "application/json" `
  -Headers @{ "X-Correlation-ID" = "team-d-test-002" } `
  -Body $body
```

Verify known chunk hashes:

```json
{
  "chunk_hashes": [
    "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
  ],
  "expected_merkle_root": "<64-character Merkle root>",
  "verification_algorithm": "merkle-tree"
}
```

### Metrics and Benchmarking

| Method | Route | Purpose |
|---|---|---|
| GET | `/api/v1/metrics/dedup?size=1000` | HashMap, AVL and Red-Black benchmark |
| GET | `/api/v1/metrics/benchmark?size=1000` | Alias for deduplication benchmarking |

## 6. Shared Storage Configuration

Team B can operate using memory or shared object storage.

Configure shared storage using environment variables:

```env
STORAGE_PROVIDER=minio
STORAGE_ENDPOINT=http://<STORAGE_IP>:9000
STORAGE_ACCESS_KEY=<access-key>
STORAGE_SECRET_KEY=<secret-key>
STORAGE_BUCKET=backup-files
STORAGE_USE_SSL=false
```

MinIO variable aliases are also supported:

```text
MINIO_ENDPOINT
MINIO_ACCESS_KEY
MINIO_SECRET_KEY
MINIO_BUCKET
MINIO_SECURE
```

When storage is configured, Team B:
- Downloads the backup object from shared storage
- Creates and deduplicates chunks
- Stores the deduplication manifest and result
- Stores the integrity result
- Provides retrieval through Team B APIs

If shared storage variables are omitted, Team B uses in-memory state.

## 7. Optional API Authentication

API authentication is optional.

Set a service token:

```env
TEAM_B_API_TOKEN=<shared-team-b-secret>
```

Protected `/api/v1/` and `/internal/v1/` requests must then include:

```text
Authorization: Bearer <shared-team-b-secret>
X-Correlation-ID: <unique-request-id>
```

Health routes are public.

If `TEAM_B_API_TOKEN` is not set, Team B accepts protected requests without authentication.

## 8. Team D Integration

Configure Team D `.env` with Team B's reachable network address:

```env
TEAM_B_MODE=real
TEAM_B_BASE_URL=http://<TEAM_B_IP>:8000
```

Team D can call these Team B routes:

```text
GET  /api/v1/chunks/index
POST /api/v1/dedup/compute
GET  /api/v1/dedup/{resultId}
POST /api/v1/integrity/verify
GET  /api/v1/metrics/dedup
```

Team B and Team D must be on the same LAN or VPN. Allow inbound TCP port `8000` in Team B's firewall.

Example Windows Firewall rule:

```powershell
New-NetFirewallRule -DisplayName "Team B API 8000" `
  -Direction Inbound `
  -Protocol TCP `
  -LocalPort 8000 `
  -Action Allow
```

Test reachability from Team D:

```powershell
Invoke-RestMethod http://<TEAM_B_IP>:8000/health
Invoke-RestMethod http://<TEAM_B_IP>:8000/api/v1/chunks/index
```

## 9. Data Flow

```text
Team C / Team D backup request
          |
          v
Team B deduplication request
          |
          v
Chunking -> SHA-256 hashing -> duplicate detection
          |
          v
Deduplication result and Merkle root
          |
          v
Team B integrity verification
          |
          v
Team C metadata database updates
```

For Team C to stop showing `NULL` Team B fields, it must receive and store Team B's result data, including:

- `dedup_result_id`
- `dedup_result` or deduplication summary
- `merkle_root`
- `verified_chunk_count`
- `corrupted_chunk_count`
- verification status
- backup or version reference

Existing rows are not automatically enriched. Reprocess the backup or update Team C's metadata record after Team B completes.

## 10. Automated Testing

Run all Team B tests:

```powershell
.\\.venv\\Scripts\\python.exe -m pytest -q
```

Run a single test file:

```powershell
.\\.venv\\Scripts\\python.exe -m pytest tests/test_chunking.py -q
```

If the virtual environment is active:

```powershell
pytest -q
```

## 11. Troubleshooting

### Team D cannot reach Team B

1. Confirm Uvicorn is running on `0.0.0.0:8000`.
2. Use Team B's IPv4 address instead of `localhost`.
3. Open port `8000` in Windows Firewall.
4. Confirm both PCs are on the same LAN or VPN.
5. Test `/health` from Team D.

### Shared storage is unavailable

- Verify `STORAGE_ENDPOINT`, credentials and bucket.
- Confirm the bucket exists.
- Confirm Team B can reach the storage server.
- Test the storage connection from Team B before starting deduplication.

### Integrity result is missing

- Run `/api/v1/dedup/compute` first.
- Confirm `backup_id` and `version_id` are provided for storage-backed processing.
- Call `/api/v1/integrity/verify` with the backup ID.
- Retrieve it using `/api/v1/integrity/{backup_id}`.
