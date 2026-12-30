// SPDX-License-Identifier: Apache-2.0

import { normalizeOrigin } from "./credentials.mjs";

export class ApiError extends Error {
  constructor(status, message, code = "api_error", details = undefined) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export async function apiRequest({
  origin,
  path,
  method = "GET",
  token = null,
  body = undefined,
  headers = {},
  responseType = "json",
  fetchImpl = globalThis.fetch,
}) {
  const base = normalizeOrigin(origin);
  const url = new URL(path, base).toString();

  const reqHeaders = new Headers(headers);
  if (token) {
    reqHeaders.set("Authorization", `Bearer ${token}`);
  }
  if (body !== undefined && !reqHeaders.has("Content-Type")) {
    reqHeaders.set("Content-Type", "application/json");
  }
  if (!reqHeaders.has("Accept")) {
    reqHeaders.set("Accept", responseType === "text" ? "text/plain" : "application/json");
  }

  let res;
  try {
    res = await fetchImpl(url, {
      method,
      headers: reqHeaders,
      body: body !== undefined ? (typeof body === "string" ? body : JSON.stringify(body)) : undefined,
    });
  } catch (err) {
    throw new ApiError(0, `Network error contacting ${base}: ${err instanceof Error ? err.message : String(err)}`, "network_error");
  }

  if (!res.ok) {
    let errMessage = `HTTP ${res.status} ${res.statusText || ""}`.trim();
    let errCode = "http_error";
    try {
      const ct = res.headers.get("content-type") || "";
      if (ct.includes("application/json")) {
        const data = await res.json();
        if (data?.error?.message) errMessage = data.error.message;
        else if (typeof data?.message === "string") errMessage = data.message;
        if (data?.error?.code) errCode = data.error.code;
      } else {
        const text = (await res.text()).trim();
        if (text) errMessage = text.slice(0, 300);
      }
    } catch {
      // Keep status-based message
    }
    throw new ApiError(res.status, errMessage, errCode);
  }

  if (responseType === "raw") {
    const bytes = new Uint8Array(await res.arrayBuffer());
    return {
      status: res.status,
      headers: res.headers,
      bytes,
    };
  }
  if (responseType === "text") {
    return {
      status: res.status,
      headers: res.headers,
      text: await res.text(),
    };
  }
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  return {
    status: res.status,
    headers: res.headers,
    data,
  };
}
