
 // src/clients/httpClient.js

async function request(url, options = {}) {
  const controller = new AbortController();
  const timeoutMs = options.timeout || 10000;

  const timeout = setTimeout(() => {
    controller.abort();
  }, timeoutMs);

  try {
    const defaultHeaders = {};

    if (
      typeof FormData === "undefined" ||
      !(options.body instanceof FormData)
    ) {
      defaultHeaders["Content-Type"] = "application/json";
    }

    const headers = {
      ...defaultHeaders,
      ...(options.headers || {}),
    };

    if (
      headers["Content-Type"] === undefined ||
      headers["Content-Type"] === null
    ) {
      delete headers["Content-Type"];
    }

    const fetchOptions = { ...options };
    delete fetchOptions.timeout;

    const response = await fetch(url, {
      ...fetchOptions,
      signal: controller.signal,
      headers,
    });

    const contentType = response.headers.get("content-type") || "";
    let data;

    if (contentType.includes("application/json")) {
      try {
        data = await response.json();
      } catch (cause) {
        const error = new Error("Upstream returned malformed JSON.");
        error.status = 502;
        error.upstreamStatus = response.status;
        error.code = "UPSTREAM_INVALID_RESPONSE";
        error.cause = cause;
        throw error;
      }
    } else {
      data = await response.text();
    }

    if (!response.ok) {
      const upstreamCode =
        typeof data === "object"
          ? data?.error?.code || data?.code
          : undefined;

      const message =
        typeof data === "object"
          ? data?.error?.message ||
            data?.message ||
            `Upstream request failed with status ${response.status}`
          : `Upstream request failed with status ${response.status}`;

      const error = new Error(message);
      error.status = response.status;
      error.upstreamStatus = response.status;
      error.upstreamData = data;
      error.upstreamCode = upstreamCode;
      error.code = upstreamCode || (
        response.status >= 500
          ? "UPSTREAM_FAILURE"
          : "UPSTREAM_ERROR"
      );

      throw error;
    }

    return data;
  } catch (err) {
    if (err.name === "AbortError") {
      const timeoutErr = new Error(
        `Upstream request timed out after ${timeoutMs}ms`
      );
      timeoutErr.status = 504;
      timeoutErr.code = "UPSTREAM_TIMEOUT";
      throw timeoutErr;
    }

    if (!err.status) {
      err.status = 502;
      err.code = "UPSTREAM_FAILURE";
    }

    throw err;
  } finally {
    clearTimeout(timeout);
  }
}

module.exports = {
  request,
};
