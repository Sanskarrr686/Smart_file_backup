// test/integration.test.js
// Unit & Integration tests for Team D BFF Phase 2 & Live Integration requirements

const test = require("node:test");
const assert = require("node:assert/strict");
const config = require("../src/config/env");
const identityAdapter = require("../src/utils/identityAdapter");
const teamCClient = require("../src/clients/teamCClient");
const teamAClient = require("../src/clients/teamAClient");
const teamBClient = require("../src/clients/teamBClient");
const storageClient = require("../src/storage/storageClient");
const filesController = require("../src/controllers/filesController");
const backupService = require("../src/services/backupService");
const fileService = require("../src/services/fileService");
const restoreService = require("../src/services/restoreService");
const dashboardService = require("../src/services/dashboardService");
const reportService = require("../src/services/reportService");
const auditService = require("../src/services/auditService");
const userService = require("../src/services/userService");

test("IDENTITY ADAPTER: 1. Successful mapping resolution from config", () => {
  const origMap = config.teamC.identityMap;
  config.teamC.identityMap = '{"u_101":1,"u_102":2,"u_103":3}';

  try {
    const empUser = { user_id: "u_101", role: "Employee" };
    const adminUser = { user_id: "u_102", role: "IT Admin" };
    const auditorUser = { user_id: "u_103", role: "Auditor" };

    assert.equal(identityAdapter.getRequiredTeamCUserId(empUser), 1);
    assert.equal(identityAdapter.getRequiredTeamCUserId(adminUser), 2);
    assert.equal(identityAdapter.getRequiredTeamCUserId(auditorUser), 3);
  } finally {
    config.teamC.identityMap = origMap;
  }
});

test("IDENTITY ADAPTER: 2. Missing mapping fails closed with IDENTITY_MAPPING_ERROR", () => {
  const origMap = config.teamC.identityMap;
  const origMode = config.teamC.mode;

  config.teamC.mode = "real";
  config.teamC.identityMap = '{"u_101":1}';

  try {
    const unknownUser = { user_id: "u_999", role: "Employee" };
    assert.throws(
      () => identityAdapter.getRequiredTeamCUserId(unknownUser),
      (err) => {
        assert.equal(err.code, "IDENTITY_MAPPING_ERROR");
        assert.equal(err.status, 400);
        return true;
      }
    );
  } finally {
    config.teamC.identityMap = origMap;
    config.teamC.mode = origMode;
  }
});

test("IDENTITY ADAPTER: 3. User ownership matching helper", () => {
  const origMap = config.teamC.identityMap;
  config.teamC.identityMap = '{"u_101":1}';

  try {
    const empUser = { user_id: "u_101", role: "Employee" };
    assert.equal(identityAdapter.matchesUser("u_101", empUser), true);
    assert.equal(identityAdapter.matchesUser(1, empUser), true);
    assert.equal(identityAdapter.matchesUser("1", empUser), true);
    assert.equal(identityAdapter.matchesUser(2, empUser), false);
    assert.equal(identityAdapter.matchesUser("u_102", empUser), false);
  } finally {
    config.teamC.identityMap = origMap;
  }
});

test("USER SERVICE: user listing forwards the authenticated actor and correlation ID", async () => {
  const originalMode = config.teamC.mode;
  const originalGetUsers = teamCClient.getUsers;
  const actor = {
    user_id: "td-admin-1",
    teamC_user_id: 41,
    role: "IT Admin",
    teamC_role: "IT Admin",
  };
  let receivedOptions;

  config.teamC.mode = "real";
  teamCClient.getUsers = async (options) => {
    receivedOptions = options;
    return [{
      user_id: 7,
      username: "staff",
      name: "Staff Member",
      email: "staff@example.test",
      role: "Employee",
      is_active: 1,
    }];
  };

  try {
    const users = await userService.listUsers(actor, "corr-users-list");
    assert.equal(receivedOptions.user, actor);
    assert.equal(receivedOptions.correlationId, "corr-users-list");
    assert.equal(users[0].status, "ACTIVE");
    assert.equal(users[0].email, "staff@example.test");
    assert.equal(users[0].created_at, undefined);
  } finally {
    config.teamC.mode = originalMode;
    teamCClient.getUsers = originalGetUsers;
  }
});

test("USER SERVICE: enabling a disabled user goes directly to the supported update route", async () => {
  const originalMode = config.teamC.mode;
  const originalGetUser = teamCClient.getUser;
  const originalUpdateUserStatus = teamCClient.updateUserStatus;
  let receivedOptions;

  config.teamC.mode = "mock";
  teamCClient.getUser = async () => {
    throw new Error("Disabled accounts cannot be read through the integration route.");
  };
  teamCClient.updateUserStatus = async (userId, status, options) => {
    assert.equal(userId, "8");
    assert.equal(status, "ACTIVE");
    receivedOptions = options;
    return { user_id: 8, is_active: true };
  };

  try {
    const actor = { user_id: "u_102", role: "IT Admin" };
    const updatedUser = await userService.updateUserStatus(
      "8",
      "ACTIVE",
      actor,
      "corr-user-enable"
    );
    assert.equal(receivedOptions.user, actor);
    assert.equal(receivedOptions.correlationId, "corr-user-enable");
    assert.equal(updatedUser.status, "ACTIVE");
  } finally {
    config.teamC.mode = originalMode;
    teamCClient.getUser = originalGetUser;
    teamCClient.updateUserStatus = originalUpdateUserStatus;
  }
});

test("TEAM C USER API: list, create, and enable/disable assert the authenticated admin identity", async () => {
  const originalMode = config.teamC.mode;
  const originalSecret = config.teamC.serviceSecret;
  const originalFetch = global.fetch;
  const actor = {
    user_id: "td-admin-1",
    teamC_user_id: 41,
    role: "IT Admin",
    teamC_role: "IT Admin",
  };
  const requests = [];

  config.teamC.mode = "real";
  config.teamC.serviceSecret = "user_management_test_secret";
  global.fetch = async (url, options) => {
    requests.push({ url, ...options });
    const payload = options.method === "POST"
      ? { user_id: 8, username: "newstaff", role: "Employee", is_active: true }
      : options.method === "PATCH"
        ? { user_id: 8, is_active: false }
        : [{
          user_id: 8,
          username: "newstaff",
          name: "New Staff",
          email: "newstaff@example.test",
          role: "Employee",
          is_active: true,
        }];

    return {
      ok: true,
      status: options.method === "POST" ? 201 : 200,
      headers: { get: () => "application/json" },
      json: async () => ({ data: payload, meta: { correlation_id: "corr-user-op" } }),
    };
  };

  try {
    const options = { user: actor, correlationId: "corr-user-op" };
    await teamCClient.getUsers(options);
    await teamCClient.createUser({
      username: "newstaff",
      password: "temporary-pass",
      role: "Employee",
      name: "New Staff",
    }, options);
    await teamCClient.updateUserStatus(8, "DISABLED", options);

    assert.equal(requests.length, 3);
    for (const request of requests) {
      assert.equal(request.headers.Authorization, "Bearer user_management_test_secret");
      assert.equal(request.headers["X-TeamC-User-Id"], "41");
      assert.equal(request.headers["X-TeamC-Role"], "IT Admin");
      assert.equal(request.headers["X-Correlation-ID"], "corr-user-op");
    }

    assert.equal(requests[0].url.endsWith("/api/v1/users"), true);
    assert.equal(requests[1].method, "POST");
    assert.equal(requests[1].url.endsWith("/api/v1/users"), true);
    assert.equal(requests[2].method, "PATCH");
    assert.equal(requests[2].url.endsWith("/api/v1/users/8"), true);
    assert.deepEqual(JSON.parse(requests[2].body), { is_active: false });
  } finally {
    config.teamC.mode = originalMode;
    config.teamC.serviceSecret = originalSecret;
    global.fetch = originalFetch;
  }
});

test("TEAM C USER API: missing or unmapped identity fails closed", async () => {
  const originalMode = config.teamC.mode;
  const originalMap = config.teamC.identityMap;
  const originalFetch = global.fetch;
  let requestMade = false;

  config.teamC.mode = "real";
  config.teamC.identityMap = '{"td-admin-1":41}';
  global.fetch = async () => {
    requestMade = true;
    throw new Error("A request should not be made without mapped identity.");
  };

  try {
    await assert.rejects(teamCClient.getUsers(), (err) => {
      assert.equal(err.code, "IDENTITY_REQUIRED");
      return true;
    });

    await assert.rejects(
      teamCClient.getUsers({
        user: { user_id: "td-unmapped", role: "IT Admin" },
      }),
      (err) => {
        assert.equal(err.code, "IDENTITY_MAPPING_ERROR");
        return true;
      }
    );
    assert.equal(requestMade, false);
  } finally {
    config.teamC.mode = originalMode;
    config.teamC.identityMap = originalMap;
    global.fetch = originalFetch;
  }
});

test("TEAM C HEADERS: 1. Protected Team C requests send Authorization, X-TeamC-User-Id, and X-TeamC-Role headers", async () => {
  const origMode = config.teamC.mode;
  const origSecret = config.teamC.serviceSecret;
  const origMap = config.teamC.identityMap;
  const origFetch = global.fetch;

  config.teamC.mode = "real";
  config.teamC.serviceSecret = "test_service_secret_12345";
  config.teamC.identityMap = '{"u_101":100}';

  let capturedHeaders = null;

  global.fetch = async (url, options) => {
    capturedHeaders = options.headers;
    return {
      ok: true,
      status: 200,
      headers: { get: () => "application/json" },
      json: async () => ({ data: [] }),
    };
  };

  try {
    const user = { user_id: "u_101", role: "Employee" };
    await teamCClient.getFiles(user);

    assert.ok(capturedHeaders);
    assert.equal(capturedHeaders["Authorization"], "Bearer test_service_secret_12345");
    assert.equal(capturedHeaders["X-TeamC-User-Id"], "100");
    assert.equal(capturedHeaders["X-TeamC-Role"], "Employee");
  } finally {
    config.teamC.mode = origMode;
    config.teamC.serviceSecret = origSecret;
    config.teamC.identityMap = origMap;
    global.fetch = origFetch;
  }
});

test("TEAM C HEADERS: 2. Missing service secret in live mode fails closed with CONFIG_ERROR", async () => {
  const origMode = config.teamC.mode;
  const origSecret = config.teamC.serviceSecret;

  config.teamC.mode = "real";
  config.teamC.serviceSecret = "";

  try {
    const user = { user_id: "u_101", role: "Employee" };
    await assert.rejects(
      async () => {
        await teamCClient.getFiles(user);
      },
      (err) => {
        assert.equal(err.code, "CONFIG_ERROR");
        assert.equal(err.status, 500);
        return true;
      }
    );
  } finally {
    config.teamC.mode = origMode;
    config.teamC.serviceSecret = origSecret;
  }
});

test("TEAM C MULTIPART UPLOAD: 1. Live mode upload success and response parsing", async () => {
  const origMode = config.teamC.mode;
  const origSecret = config.teamC.serviceSecret;
  const origMap = config.teamC.identityMap;
  const origFetch = global.fetch;

  config.teamC.mode = "real";
  config.teamC.serviceSecret = "secret_abc_123";
  config.teamC.identityMap = '{"u_101":1}';

  let capturedMethod = null;
  let capturedHeaders = null;
  let capturedBody = null;

  global.fetch = async (url, options) => {
    capturedMethod = options.method;
    capturedHeaders = options.headers;
    capturedBody = options.body;

    return {
      ok: true,
      status: 201,
      headers: { get: () => "application/json" },
      json: async () => ({
        data: {
          file_id: 501,
          object_key: "files/2026/10/501/report.pdf",
          storage_bucket: "smart-file-backup",
          file_name: "report.pdf",
          user_id: 1,
          size_bytes: 1024,
          created_at: "2026-10-10T12:00:00Z",
        },
      }),
    };
  };

  try {
    const user = { user_id: "u_101", role: "Employee" };
    const dummyFile = {
      originalname: "report.pdf",
      mimetype: "application/pdf",
      size: 1024,
      buffer: Buffer.from("pdf bytes"),
    };

    const res = await fileService.uploadFile({
      file: dummyFile,
      user,
      idempotencyKey: "idem_live_test_1",
    });

    assert.equal(capturedMethod, "POST");
    assert.ok(capturedBody instanceof FormData);
    assert.equal(capturedHeaders["Authorization"], "Bearer secret_abc_123");
    assert.equal(capturedHeaders["X-TeamC-User-Id"], "1");
    assert.equal(capturedHeaders["X-TeamC-Role"], "Employee");

    assert.equal(res.file_id, 501);
    assert.equal(res.name, "report.pdf");
    assert.equal(res.object_key, "files/2026/10/501/report.pdf");
    assert.equal(res.storage_reference.bucket, "smart-file-backup");
    assert.equal(res.storage_reference.key, "files/2026/10/501/report.pdf");
    assert.equal(res.status, "REGISTERED");
  } finally {
    config.teamC.mode = origMode;
    config.teamC.serviceSecret = origSecret;
    config.teamC.identityMap = origMap;
    global.fetch = origFetch;
  }
});

test("TEAM C MULTIPART UPLOAD: 2. Malformed envelope (missing file_id) throws UPSTREAM_FAILURE", async () => {
  const origMode = config.teamC.mode;
  const origSecret = config.teamC.serviceSecret;
  const origMap = config.teamC.identityMap;
  const origFetch = global.fetch;

  config.teamC.mode = "real";
  config.teamC.serviceSecret = "secret_abc_123";
  config.teamC.identityMap = '{"u_101":1}';

  global.fetch = async () => ({
    ok: true,
    status: 201,
    headers: { get: () => "application/json" },
    json: async () => ({
      data: {
        object_key: "files/2026/10/invalid/report.pdf",
        // missing file_id!
      },
    }),
  });

  try {
    const user = { user_id: "u_101", role: "Employee" };
    const dummyFile = {
      originalname: "report.pdf",
      mimetype: "application/pdf",
      size: 1024,
      buffer: Buffer.from("pdf bytes"),
    };

    await assert.rejects(
      async () => {
        await fileService.uploadFile({
          file: dummyFile,
          user,
          idempotencyKey: "idem_live_fail_1",
        });
      },
      (err) => {
        assert.equal(err.code, "UPSTREAM_FAILURE");
        return true;
      }
    );

    global.fetch = async () => ({
      ok: true,
      status: 201,
      headers: { get: () => "application/json" },
      json: async () => ({
        data: {
          file_id: 502,
          storage_key: "non-authoritative/alternate.pdf",
          file_name: "report.pdf",
          user_id: 1,
        },
      }),
    });

    await assert.rejects(
      async () => {
        await fileService.uploadFile({
          file: dummyFile,
          user,
          idempotencyKey: "idem_live_fail_2",
        });
      },
      (err) => {
        assert.equal(err.code, "UPSTREAM_FAILURE");
        assert.match(err.message, /authoritative object_key/);
        return true;
      }
    );
  } finally {
    config.teamC.mode = origMode;
    config.teamC.serviceSecret = origSecret;
    config.teamC.identityMap = origMap;
    global.fetch = origFetch;
  }
});

test("FILE ACCESS: Uses Team C object_key and rejects missing live storage keys", async () => {
  const originalMode = config.teamC.mode;
  const originalGetFile = teamCClient.getFile;
  const originalGetSignedUrl = storageClient.getSignedUrl;
  let signedParams;

  config.teamC.mode = "real";
  teamCClient.getFile = async () => ({
    file_id: 501,
    name: "report.pdf",
    object_key: "teamc/authoritative/object-key.pdf",
    storage_key: "stale/alternate-key.pdf",
    owner_id: 100,
  });
  storageClient.getSignedUrl = async (params) => {
    signedParams = params;
    return "https://storage.invalid/signed";
  };

  try {
    const result = await fileService.getSignedDownloadUrl(501, {
      user_id: "teamc:100",
      teamC_user_id: 100,
      role: "IT Admin",
    });
    assert.equal(result.storage_reference.key, "teamc/authoritative/object-key.pdf");
    assert.equal(signedParams.key, "teamc/authoritative/object-key.pdf");

    teamCClient.getFile = async () => ({
      file_id: 502,
      name: "without-key.pdf",
      storage_key: "non-authoritative/guess.pdf",
    });
    await assert.rejects(
      fileService.getSignedDownloadUrl(502, {
        user_id: "teamc:100",
        teamC_user_id: 100,
        role: "IT Admin",
      }),
      (err) => {
        assert.equal(err.code, "STORAGE_REFERENCE_UNAVAILABLE");
        assert.equal(err.status, 502);
        return true;
      }
    );
  } finally {
    config.teamC.mode = originalMode;
    teamCClient.getFile = originalGetFile;
    storageClient.getSignedUrl = originalGetSignedUrl;
  }
});

test("IDEMPOTENCY: 1. Prevents cross-user cache leakage", async () => {
  fileService.clearUploadIdempotencyCache();

  const userA = { user_id: "u_101", role: "Employee" };
  const userB = { user_id: "u_102", role: "IT Admin" };
  const sharedKey = "shared_idempotency_key_123";

  const fileA = {
    originalname: "fileA.txt",
    mimetype: "text/plain",
    size: 100,
    buffer: Buffer.from("content A"),
  };

  const fileB = {
    originalname: "fileB.txt",
    mimetype: "text/plain",
    size: 200,
    buffer: Buffer.from("content B"),
  };

  const resA = await fileService.uploadFile({ file: fileA, user: userA, idempotencyKey: sharedKey });
  const resB = await fileService.uploadFile({ file: fileB, user: userB, idempotencyKey: sharedKey });

  assert.notEqual(resA.file_id, resB.file_id);
  assert.equal(resA.name, "fileA.txt");
  assert.equal(resB.name, "fileB.txt");
});

test("OWNERSHIP & ROLE ENFORCEMENT: 1. Employee forbidden from viewing other user's file", async () => {
  const empA = { user_id: "u_101", role: "Employee" };
  const empB = { user_id: "u_102", role: "Employee" };

  const file = await teamCClient.registerFile({
    file_id: "f_owner_test_101",
    name: "secret_file.doc",
    size_bytes: 500,
    owner_id: "u_101",
  });

  const retrieved = await fileService.getFileById("f_owner_test_101", empA);
  assert.equal(retrieved.file_id, "f_owner_test_101");

  await assert.rejects(
    async () => {
      await fileService.getFileById("f_owner_test_101", empB);
    },
    (err) => {
      assert.equal(err.status, 403);
      assert.equal(err.code, "FORBIDDEN");
      return true;
    }
  );
});

test("TEAM A INTEGRATION: 1. Submit, Status & Cancel job in mock & live modes", async () => {
  const origMode = config.teamA.mode;

  config.teamA.mode = "mock";
  const mockSubmit = await teamAClient.submitJob({ job_id: "job_test_1", file_id: "f_1" });
  assert.equal(mockSubmit.job_id, "job_test_1");

  const mockStatus = await teamAClient.getJobStatus("job_test_1");
  assert.ok(mockStatus);

  const mockCancel = await teamAClient.cancelJob("job_test_1");
  assert.equal(mockCancel.state, "CANCELLED");

  config.teamA.mode = "real";
  const origFetch = global.fetch;
  global.fetch = async (url, options) => {
    if (url.endsWith("/cancel")) {
      return { ok: true, status: 200, headers: { get: () => "application/json" }, json: async () => ({ job_id: "job_test_live", state: "CANCELLED" }) };
    }
    if (options && options.method === "POST") {
      return { ok: true, status: 201, headers: { get: () => "application/json" }, json: async () => ({ job_id: "job_test_live", state: "REQUESTED" }) };
    }
    return { ok: true, status: 200, headers: { get: () => "application/json" }, json: async () => ({ job_id: "job_test_live", state: "RUNNING" }) };
  };

  try {
    const liveSubmit = await teamAClient.submitJob({ job_id: "job_test_live", file_id: "f_1" });
    assert.equal(liveSubmit.job_id, "job_test_live");

    const liveStatus = await teamAClient.getJobStatus("job_test_live");
    assert.equal(liveStatus.state, "RUNNING");

    const liveCancel = await teamAClient.cancelJob("job_test_live");
    assert.equal(liveCancel.state, "CANCELLED");
  } finally {
    config.teamA.mode = origMode;
    global.fetch = origFetch;
  }
});

test("TEAM B INTEGRATION: 1. Dedup & Integrity check in mock & live modes", async () => {
  const origMode = config.teamB.mode;

  config.teamB.mode = "mock";
  const dedupMock = await teamBClient.computeDedup({ hashes: ["h1", "h2"] });
  assert.ok(dedupMock.unique_chunks);

  const verifyMock = await teamBClient.verifyIntegrity({
    chunk_hashes: ["chk1"],
    expected_merkle_root: "root_mock",
  });
  assert.equal(verifyMock.verified, true);
  assert.equal(verifyMock.status, "VERIFIED");

  config.teamB.mode = "real";
  const origFetch = global.fetch;
  global.fetch = async (url) => {
    if (url.includes("/dedup/compute")) {
      return { ok: true, status: 200, headers: { get: () => "application/json" }, json: async () => ({ result_id: "ded_live_1", savings_ratio: 0.4 }) };
    }
    if (url.includes("/integrity/verify")) {
      return { ok: true, status: 200, headers: { get: () => "application/json" }, json: async () => ({ status: "VERIFIED", merkle_root: "root_live_1" }) };
    }
    return { ok: false, status: 502, headers: { get: () => "application/json" }, json: async () => ({ message: "error" }) };
  };

  try {
    const dedupLive = await teamBClient.computeDedup({ hashes: ["h1"] });
    assert.equal(dedupLive.result_id, "ded_live_1");

    const verifyLive = await teamBClient.verifyIntegrity({
      chunk_hashes: ["c1"],
      expected_merkle_root: "root_live_1",
    });
    assert.equal(verifyLive.status, "VERIFIED");
  } finally {
    config.teamB.mode = origMode;
    global.fetch = origFetch;
  }
});

test(
  "LIVE SERVER OPT-IN: Team C health check",
  {
    skip:
      process.env.SKIP_LIVE_TESTS === "true" ||
      !process.env.TEST_LIVE_TEAM_C_URL,
  },
  async () => {
    const res = await fetch(`${process.env.TEST_LIVE_TEAM_C_URL}/`);
    assert.equal(res.status, 200);
  }
);

test("TEAM C CONTRACT: File lookup uses the documented list endpoint", async () => {
  const originalMode = config.teamC.mode;
  const originalSecret = config.teamC.serviceSecret;
  const originalFetch = global.fetch;
  const requested = [];

  config.teamC.mode = "real";
  config.teamC.serviceSecret = "test-service-secret";
  global.fetch = async (url, options) => {
    requested.push({ url, headers: options.headers });
    return {
      ok: true,
      status: 200,
      headers: { get: () => "application/json" },
      json: async () => ({
        data: {
          items: [
            {
              file_id: 501,
              file_name: "report.pdf",
              user_id: 100,
            },
          ],
        },
      }),
    };
  };

  try {
    const file = await teamCClient.getFile(501, {
      user: {
        user_id: "teamc:100",
        teamC_user_id: 100,
        role: "Employee",
        teamC_role: "Employee",
      },
    });

    assert.equal(file.file_name, "report.pdf");
    assert.equal(requested.length, 1);
    assert.match(requested[0].url, /\/api\/v1\/files$/);
    assert.equal(requested[0].headers["X-TeamC-User-Id"], "100");
    assert.equal(requested[0].headers["X-TeamC-Role"], "Employee");
  } finally {
    config.teamC.mode = originalMode;
    config.teamC.serviceSecret = originalSecret;
    global.fetch = originalFetch;
  }
});

test("TEAM C CONTRACT: Backup creation includes required identity and idempotency", async () => {
  const originalMode = config.teamC.mode;
  const originalSecret = config.teamC.serviceSecret;
  const originalFetch = global.fetch;
  let captured;

  config.teamC.mode = "real";
  config.teamC.serviceSecret = "test-service-secret";
  global.fetch = async (_url, options) => {
    captured = options;
    return {
      ok: true,
      status: 201,
      headers: { get: () => "application/json" },
      json: async () => ({ data: { backup_id: 901, state: "REQUESTED" } }),
    };
  };

  try {
    await teamCClient.createBackup(
      {
        user_id: 100,
        file_id: 501,
        version_id: 7001,
        backup_type: "FULL",
      },
      {
        user: {
          user_id: "teamc:100",
          teamC_user_id: 100,
          role: "Employee",
          teamC_role: "Employee",
        },
        idempotencyKey: "backup-contract-test",
      }
    );

    assert.deepEqual(JSON.parse(captured.body), {
      user_id: 100,
      file_id: 501,
      version_id: 7001,
      backup_type: "FULL",
    });
    assert.equal(captured.headers["Idempotency-Key"], "backup-contract-test");
    assert.equal(captured.headers["X-TeamC-User-Id"], "100");
    assert.equal(captured.headers["X-TeamC-Role"], "Employee");
  } finally {
    config.teamC.mode = originalMode;
    config.teamC.serviceSecret = originalSecret;
    global.fetch = originalFetch;
  }
});

test("TEAM C CONTRACT: Backup collection forwards filters with authenticated identity", async () => {
  const originalMode = config.teamC.mode;
  const originalSecret = config.teamC.serviceSecret;
  const originalFetch = global.fetch;
  let captured;

  config.teamC.mode = "real";
  config.teamC.serviceSecret = "test-service-secret";
  global.fetch = async (url, options) => {
    captured = { url: new URL(url), options };
    return {
      ok: true,
      status: 200,
      headers: { get: () => "application/json" },
      json: async () => ({
        data: { items: [{ backup_id: 901, user_id: 100 }], total: 1 },
      }),
    };
  };

  try {
    const result = await teamCClient.getBackups(
      {
        user_id: "teamc:100",
        teamC_user_id: 100,
        role: "Employee",
        teamC_role: "Employee",
      },
      { limit: "10", offset: "20", file_id: "501", state: "COMPLETED" }
    );

    assert.equal(captured.url.pathname, "/api/v1/backups");
    assert.deepEqual(Object.fromEntries(captured.url.searchParams), {
      limit: "10",
      offset: "20",
      file_id: "501",
      state: "COMPLETED",
      user_id: "100",
    });
    assert.equal(captured.options.headers["X-TeamC-User-Id"], "100");
    assert.equal(captured.options.headers["X-TeamC-Role"], "Employee");
    assert.ok(captured.options.headers.Authorization);
    assert.equal(result.items[0].backup_id, 901);
    assert.equal(result.total, 1);
  } finally {
    config.teamC.mode = originalMode;
    config.teamC.serviceSecret = originalSecret;
    global.fetch = originalFetch;
  }
});

test("TEAM C CONTRACT: Restore collection forwards filters with authenticated identity", async () => {
  const originalMode = config.teamC.mode;
  const originalSecret = config.teamC.serviceSecret;
  const originalFetch = global.fetch;
  let captured;

  config.teamC.mode = "real";
  config.teamC.serviceSecret = "test-service-secret";
  global.fetch = async (url, options) => {
    captured = { url: new URL(url), options };
    return {
      ok: true,
      status: 200,
      headers: { get: () => "application/json" },
      json: async () => ({
        data: { items: [{ restore_id: 701, user_id: 100 }], total: 1 },
      }),
    };
  };

  try {
    const result = await teamCClient.getRestores(
      {
        user_id: "teamc:100",
        teamC_user_id: 100,
        role: "Employee",
        teamC_role: "Employee",
      },
      { limit: "5", offset: "10", backup_id: "901", commit_status: "COMPLETED" }
    );

    assert.equal(captured.url.pathname, "/api/v1/restores");
    assert.deepEqual(Object.fromEntries(captured.url.searchParams), {
      limit: "5",
      offset: "10",
      backup_id: "901",
      commit_status: "COMPLETED",
      user_id: "100",
    });
    assert.equal(captured.options.headers["X-TeamC-User-Id"], "100");
    assert.equal(captured.options.headers["X-TeamC-Role"], "Employee");
    assert.ok(captured.options.headers.Authorization);
    assert.equal(result.items[0].restore_id, 701);
    assert.equal(result.total, 1);
  } finally {
    config.teamC.mode = originalMode;
    config.teamC.serviceSecret = originalSecret;
    global.fetch = originalFetch;
  }
});

test("TEAM C CONTRACT: Backup status uses the documented detail endpoint", async () => {
  const originalMode = config.teamC.mode;
  const originalSecret = config.teamC.serviceSecret;
  const originalFetch = global.fetch;
  let captured;

  config.teamC.mode = "real";
  config.teamC.serviceSecret = "test-service-secret";
  global.fetch = async (url, options) => {
    captured = { url: new URL(url), options };
    return {
      ok: true,
      status: 200,
      headers: { get: () => "application/json" },
      json: async () => ({ data: { backup_id: 901, state: "COMPLETED" } }),
    };
  };

  try {
    const result = await teamCClient.getBackup(901, {
      user: {
        user_id: "teamc:100",
        teamC_user_id: 100,
        role: "Employee",
        teamC_role: "Employee",
      },
    });

    assert.equal(captured.url.pathname, "/api/v1/backups/901");
    assert.equal(captured.options.headers["X-TeamC-User-Id"], "100");
    assert.equal(captured.options.headers["X-TeamC-Role"], "Employee");
    assert.ok(captured.options.headers.Authorization);
    assert.equal(result.state, "COMPLETED");
  } finally {
    config.teamC.mode = originalMode;
    config.teamC.serviceSecret = originalSecret;
    global.fetch = originalFetch;
  }
});

test("FILES VERIFY: Requires supported inputs and reports pass only for verified response", async () => {
  const originalMode = config.teamB.mode;
  const originalVerify = teamBClient.verifyIntegrity;
  const originalControllerClient =
    require("../src/clients/teamBClient").verifyIntegrity;
  let callCount = 0;

  config.teamB.mode = "real";
  teamBClient.verifyIntegrity = async (payload) => {
    callCount += 1;
    assert.deepEqual(payload, { backup_id: "backup-901" });
    return { verified: false, status: "FAILED" };
  };

  const invoke = (body) => {
    let statusCode;
    let responseBody;
    const req = { body, correlationId: "verify-test" };
    const res = {
      req,
      status(code) {
        statusCode = code;
        return this;
      },
      json(value) {
        responseBody = value;
        return value;
      },
    };

    return filesController.verifyPreview(req, res, (error) => {
      throw error;
    }).then(() => ({ statusCode, responseBody }));
  };

  try {
    const invalid = await invoke({ file_id: "f_001", name: "report.pdf" });
    assert.equal(invalid.statusCode, 400);
    assert.equal(invalid.responseBody.error.code, "VALIDATION_ERROR");
    assert.equal(callCount, 0);

    const failedVerification = await invoke({ backup_id: "backup-901" });
    assert.equal(failedVerification.statusCode, 200);
    assert.equal(failedVerification.responseBody.data.verified, false);
    assert.equal(failedVerification.responseBody.data.status, "FAILED");
    assert.equal(failedVerification.responseBody.data.integrity_passed, false);
    assert.equal(callCount, 1);

    teamBClient.verifyIntegrity = async () => ({
      verified: true,
      status: "VERIFIED",
    });
    const passedVerification = await invoke({
      chunk_hashes: ["hash-1"],
      expected_merkle_root: "root-1",
    });
    assert.equal(passedVerification.responseBody.data.integrity_passed, true);
  } finally {
    config.teamB.mode = originalMode;
    teamBClient.verifyIntegrity = originalVerify;
    require("../src/clients/teamBClient").verifyIntegrity =
      originalControllerClient;
  }
});

test("INTEGRITY REPORT: Maps Team B field names without defaulting missing counts", async () => {
  const originalMethods = {
    getBackups: teamCClient.getBackups,
    getDedupResult: teamBClient.getDedupResult,
    getVerification: teamBClient.getVerification,
  };

  teamCClient.getBackups = async () => ({
    items: [{ backup_id: "backup-901", state: "COMPLETED" }],
  });
  teamBClient.getDedupResult = async () => ({
    backup_id: "backup-901",
    dedup_result_id: "dedup-901",
  });
  teamBClient.getVerification = async () => ({
    backup_id: "backup-901",
    verified: false,
    status: "FAILED",
    expected_merkle_root: "expected-root",
    actual_merkle_root: "actual-root",
    verified_chunk_count: 7,
    corrupted_chunk_count: 2,
  });

  try {
    const result = await reportService.getIntegrityReport({
      user_id: "teamc:100",
      teamC_user_id: 100,
      role: "IT Admin",
    });
    const verification = result.verification_results[0];
    assert.equal(verification.expected_merkle_root, "expected-root");
    assert.equal(verification.actual_merkle_root, "actual-root");
    assert.equal(verification.verified_chunk_count, 7);
    assert.equal(verification.corrupted_chunk_count, 2);
    assert.equal(verification.verified, false);
    assert.equal(verification.status, "FAILED");

    let verificationCalls = 0;
    teamBClient.getDedupResult = async () => ({
      backup_id: "different-backup",
      dedup_result_id: "dedup-901",
    });
    teamBClient.getVerification = async () => {
      verificationCalls += 1;
      return { verified: true, status: "VERIFIED" };
    };
    const withoutManifest = await reportService.getIntegrityReport({
      user_id: "teamc:100",
      teamC_user_id: 100,
      role: "IT Admin",
    });
    assert.equal(verificationCalls, 0);
    assert.deepEqual(withoutManifest.verification_results, []);

    teamBClient.getDedupResult = async () => ({
      backup_id: "backup-901",
      dedup_result_id: "dedup-901",
    });
    teamBClient.getVerification = async () => ({
      backup_id: "backup-901",
      verified: false,
      status: "FAILED",
    });
    const missingCounts = await reportService.getIntegrityReport({
      user_id: "teamc:100",
      teamC_user_id: 100,
      role: "IT Admin",
    });
    assert.equal(
      missingCounts.verification_results[0].verified_chunk_count,
      undefined
    );
    assert.equal(
      missingCounts.verification_results[0].corrupted_chunk_count,
      undefined
    );
  } finally {
    Object.assign(teamCClient, { getBackups: originalMethods.getBackups });
    Object.assign(teamBClient, {
      getDedupResult: originalMethods.getDedupResult,
      getVerification: originalMethods.getVerification,
    });
  }
});

test("INTEGRITY REPORT: Uses saved verification records before running verification", async () => {
  const originalMethods = {
    getBackups: teamCClient.getBackups,
    getDedupResult: teamBClient.getDedupResult,
    getStoredVerification: teamBClient.getStoredVerification,
    getVerification: teamBClient.getVerification,
  };
  let verifyCalls = 0;

  teamCClient.getBackups = async () => ({
    items: [{
      backup_id: "backup-saved",
      file_id: "file-1",
      file_name: "report.pdf",
      version_id: "version-1",
      state: "COMPLETED",
    }],
  });
  teamBClient.getDedupResult = async () => ({
    backup_id: "backup-saved",
    dedup_result_id: "dedup-saved",
  });
  teamBClient.getStoredVerification = async () => ({
    backup_id: "backup-saved",
    verified: true,
    status: "VERIFIED",
    total_chunks: 4,
    verified_chunk_count: 4,
    corrupted_chunk_count: 0,
    expected_merkle_root: "saved-root",
    actual_merkle_root: "saved-root",
  });
  teamBClient.getVerification = async () => {
    verifyCalls += 1;
    return { verified: false, status: "FAILED" };
  };

  try {
    const result = await reportService.getIntegrityReport({
      user_id: "teamc:100",
      teamC_user_id: 100,
      role: "IT Admin",
    });

    assert.equal(verifyCalls, 0);
    assert.equal(result.verification_results.length, 1);
    assert.equal(result.verification_results[0].file_name, "report.pdf");
    assert.equal(result.verification_results[0].total_chunks, 4);
    assert.equal(result.verification_results[0].status, "VERIFIED");
  } finally {
    Object.assign(teamCClient, { getBackups: originalMethods.getBackups });
    Object.assign(teamBClient, {
      getDedupResult: originalMethods.getDedupResult,
      getStoredVerification: originalMethods.getStoredVerification,
      getVerification: originalMethods.getVerification,
    });
  }
});

test("INTEGRITY REPORT: Unwraps Team B API response envelopes", async () => {
  const originalMode = config.teamB.mode;
  const originalFetch = global.fetch;
  let verificationRequestBody;
  config.teamB.mode = "real";
  global.fetch = async (url, options) => {
    let data;
    if (String(url).includes("/dedup/backup/")) {
      data = {
          backup_id: "backup-envelope",
          dedup_result_id: "dedup-envelope",
      };
    } else if (String(url).endsWith("/integrity/verify")) {
      verificationRequestBody = JSON.parse(options.body);
      data = {
          backup_id: "backup-envelope",
          verified: true,
          status: "VERIFIED",
      };
    } else {
      data = {
          backup_id: "backup-envelope",
          verified: true,
          status: "VERIFIED",
          expected_merkle_root: "envelope-root",
      };
    }
    return {
      ok: true,
      status: 200,
      headers: { get: () => "application/json" },
      json: async () => ({ data, meta: { api_version: "v1" } }),
    };
  };

  try {
    const dedup = await teamBClient.getDedupResult({
      backup_id: "backup-envelope",
    });
    const stored = await teamBClient.getStoredVerification("backup-envelope");
    await teamBClient.getVerification(21);

    assert.equal(teamBClient.hasStoredManifest(dedup, "backup-envelope"), true);
    assert.equal(stored.expected_merkle_root, "envelope-root");
    assert.deepEqual(verificationRequestBody, { backup_id: "21" });
  } finally {
    config.teamB.mode = originalMode;
    global.fetch = originalFetch;
  }
});

test("DASHBOARD: Unavailable Team C collections remain unavailable", async () => {
  const originalMethods = {
    getBackups: teamCClient.getBackups,
    getStorageReport: teamCClient.getStorageReport,
    getFiles: teamCClient.getFiles,
    getRestores: teamCClient.getRestores,
    getQueue: teamAClient.getQueue,
    getMetrics: teamAClient.getMetrics,
    getDedupMetrics: teamBClient.getDedupMetrics,
    getChunkIndex: teamBClient.getChunkIndex,
  };

  teamCClient.getBackups = async () => ({
    items: [],
    upstream_unavailable: true,
  });
  teamCClient.getStorageReport = async () => ({
    used_bytes: 1024 ** 3,
    capacity_bytes: 2 * 1024 ** 3,
  });
  teamCClient.getFiles = async () => ({
    items: [{ file_id: 501, file_name: "report.pdf" }],
  });
  teamCClient.getRestores = async () => {
    const err = new Error("No restore-list endpoint");
    err.status = 501;
    err.code = "ENDPOINT_NOT_SUPPORTED";
    throw err;
  };
  teamAClient.getQueue = async () => [];
  teamAClient.getMetrics = async () => ({ active_jobs: 0 });
  teamBClient.getDedupMetrics = async () => ({ global_savings_ratio: 0.25 });
  teamBClient.getChunkIndex = async () => ({ indexed_chunks: 12 });

  try {
    const result = await dashboardService.getDashboard({
      user_id: "teamc:100",
      teamC_user_id: 100,
      role: "Employee",
    });

    assert.deepEqual(result.stats.total_backups, { available: false });
    assert.equal(result.stats.total_files, 1);
    assert.equal(result.stats.storage_used_gb, 1);
    assert.equal(result.team_c.backups_available, false);
    assert.equal(result.team_c.restores_available, false);
    assert.equal(result.team_c.available, true);
  } finally {
    Object.assign(teamCClient, {
      getBackups: originalMethods.getBackups,
      getStorageReport: originalMethods.getStorageReport,
      getFiles: originalMethods.getFiles,
      getRestores: originalMethods.getRestores,
    });
    Object.assign(teamAClient, {
      getQueue: originalMethods.getQueue,
      getMetrics: originalMethods.getMetrics,
    });
    Object.assign(teamBClient, {
      getDedupMetrics: originalMethods.getDedupMetrics,
      getChunkIndex: originalMethods.getChunkIndex,
    });
  }
});

test("BACKUPS: Team C owns live scheduling; BFF does not submit a duplicate Team A job", async () => {
  const originalModes = {
    teamA: config.teamA.mode,
    teamC: config.teamC.mode,
  };
  const originalMethods = {
    getFile: teamCClient.getFile,
    getFileVersions: teamCClient.getFileVersions,
    createBackup: teamCClient.createBackup,
    submitJob: teamAClient.submitJob,
    recordEvent: auditService.recordEvent,
  };
  const idempotencyKey = `no-duplicate-team-a-${Date.now()}`;
  let teamASubmissions = 0;

  config.teamA.mode = "real";
  config.teamC.mode = "real";
  teamCClient.getFile = async () => ({
    file_id: 501,
    user_id: 100,
    file_name: "report.pdf",
  });
  teamCClient.getFileVersions = async () => [
    { version_id: 7001, state: "CURRENT" },
  ];
  teamCClient.createBackup = async (payload) => ({
    backup_id: 901,
    state: "REQUESTED",
    ...payload,
  });
  teamAClient.submitJob = async () => {
    teamASubmissions += 1;
  };
  auditService.recordEvent = async () => {};

  try {
    const result = await backupService.createBackup(
      {
        file_id: 501,
        file_name: "report.pdf",
        user: {
          user_id: "teamc:100",
          teamC_user_id: 100,
          role: "Employee",
        },
      },
      idempotencyKey
    );

    assert.equal(result.data.state, "REQUESTED");
    assert.equal(result.data.user_id, 100);
    assert.equal(teamASubmissions, 0);
  } finally {
    config.teamA.mode = originalModes.teamA;
    config.teamC.mode = originalModes.teamC;
    Object.assign(teamCClient, {
      getFile: originalMethods.getFile,
      getFileVersions: originalMethods.getFileVersions,
      createBackup: originalMethods.createBackup,
    });
    teamAClient.submitJob = originalMethods.submitJob;
    auditService.recordEvent = originalMethods.recordEvent;
  }
});

test("RESTORE: Real create uses Team C listed completed backup", async () => {
  const originalMode = config.teamC.mode;
  const originalMethods = {
    getFile: teamCClient.getFile,
    getFileVersions: teamCClient.getFileVersions,
    getBackups: teamCClient.getBackups,
    createRestore: teamCClient.createRestore,
  };
  let restorePayload;

  config.teamC.mode = "real";
  teamCClient.getFile = async () => ({
    file_id: 501,
    user_id: 100,
  });
  teamCClient.getFileVersions = async () => [{ version_id: 7001 }];
  teamCClient.getBackups = async () => ({
    items: [{
      backup_id: 901,
      file_id: 501,
      version_id: 7001,
      state: "COMPLETED",
    }],
  });
  teamCClient.createRestore = async (payload) => {
    restorePayload = payload;
    return { restore_id: 701, state: "PENDING" };
  };

  try {
    const result = await restoreService.createRestore(
      501,
      7001,
      {
        user_id: "teamc:100",
        teamC_user_id: 100,
        role: "Employee",
      },
      { correlationId: "restore-contract-test" }
    );
    assert.equal(result.restore_id, 701);
    assert.deepEqual(restorePayload, {
      backup_id: 901,
      version_id: 7001,
    });
  } finally {
    config.teamC.mode = originalMode;
    Object.assign(teamCClient, originalMethods);
  }
});
