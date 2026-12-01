import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { SESSION_COOKIE, verifySessionToken } from "@/features/auth/session";
import { createInternalPrincipal } from "@/features/auth/internal-principal";
import { buildProxyHeaders, resolveBackendBaseUrl } from "@/features/auth/proxy-transport";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function apiError(status: number, code: string, message: string, requestId = randomUUID()) {
  return NextResponse.json(
    { code, message, requestId, retryable: status === 429 || status >= 500, details: {} },
    { status, headers: { "X-Request-ID": requestId, "Cache-Control": "no-store" } },
  );
}

export async function GET(request: NextRequest) {
  const requestId = randomUUID();
  let session: { user: string } | null = null;
  try {
    session = await verifySessionToken(request.cookies.get(SESSION_COOKIE)?.value);
  } catch {
    return apiError(503, "AUTH_CONFIGURATION_ERROR", "OttoRestart authentication is not configured.", requestId);
  }
  if (!session) {
    return apiError(401, "UNAUTHORIZED", "Требуется авторизация в OttoRestart.", requestId);
  }

  let targetUrl: URL;
  let internalToken: string;
  try {
    const base = resolveBackendBaseUrl();
    targetUrl = new URL("/api/restart/events/stream", base);
    targetUrl.search = request.nextUrl.search;
    internalToken = createInternalPrincipal(session, false, requestId);
  } catch {
    return apiError(503, "BACKEND_CONFIGURATION_ERROR", "Сервис OttoRestart не настроен.", requestId);
  }

  const headers = buildProxyHeaders(request.headers, internalToken, requestId);
  headers.set("Accept", "text/event-stream");

  const controller = new AbortController();
  const abortOnClientDisconnect = () => controller.abort(request.signal.reason);
  if (request.signal.aborted) {
    abortOnClientDisconnect();
  } else {
    request.signal.addEventListener("abort", abortOnClientDisconnect, { once: true });
  }

  try {
    const backendResponse = await fetch(targetUrl, {
      method: "GET",
      headers,
      cache: "no-store",
      redirect: "manual",
      signal: controller.signal,
    });

    if (!backendResponse.ok || !backendResponse.body) {
      request.signal.removeEventListener("abort", abortOnClientDisconnect);
      const bodyBytes = new Uint8Array(await backendResponse.arrayBuffer());
      return new NextResponse(bodyBytes, {
        status: backendResponse.status,
        headers: {
          "Content-Type": backendResponse.headers.get("content-type") || "application/json",
          "Cache-Control": "no-store",
          "X-Request-ID": backendResponse.headers.get("x-request-id") || requestId,
        },
      });
    }

    return new Response(backendResponse.body, {
      status: 200,
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        "Connection": "keep-alive",
        "X-Accel-Buffering": "no",
        "X-Request-ID": backendResponse.headers.get("x-request-id") || requestId,
      },
    });
  } catch {
    request.signal.removeEventListener("abort", abortOnClientDisconnect);
    return apiError(503, "BACKEND_UNAVAILABLE", "Не удалось подключиться к потоку событий OttoRestart.", requestId);
  }
}
