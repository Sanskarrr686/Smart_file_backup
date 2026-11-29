const testEnvironment = {
  TEAM_A_MODE: "mock",
  TEAM_B_MODE: "mock",
  TEAM_C_MODE: "mock",
  STORAGE_MODE: "mock",
  TEAM_C_SERVICE_SECRET: "test-team-c-service-secret",
  JWT_SECRET: "test-jwt-secret",
};

for (const [name, value] of Object.entries(testEnvironment)) {
  process.env[name] = value;
}
