import http from "k6/http";
import { check, sleep } from "k6";

export const options = {
  stages: [
    { duration: "15s", target: 10 },
    { duration: "30s", target: 30 },
    { duration: "15s", target: 0 },
  ],
  thresholds: {
    http_req_failed: ["rate<0.01"],
    http_req_duration: ["p(95)<250"],
  },
};

const BASE_URL = __ENV.BASE_URL || "http://127.0.0.1:8000";
const EMAIL = __ENV.TEST_EMAIL || "loadtest@orcaobras.pro";
const PASSWORD = __ENV.TEST_PASSWORD || "LoadTest#2026!";

export function setup() {
  // Garante usuário de teste (ignora 409 se já existir)
  http.post(
    `${BASE_URL}/api/v1/auth/register`,
    JSON.stringify({
      email: EMAIL,
      password: PASSWORD,
      full_name: "Load Test User",
      organization_name: "LoadTest Engenharia",
    }),
    { headers: { "Content-Type": "application/json" } }
  );

  const loginRes = http.post(
    `${BASE_URL}/api/v1/auth/login`,
    JSON.stringify({ email: EMAIL, password: PASSWORD }),
    { headers: { "Content-Type": "application/json" } }
  );
  check(loginRes, { "login ok": (r) => r.status === 200 });
  const body = loginRes.json();
  return { token: body.access_token };
}

export default function (data) {
  const headers = {
    Authorization: `Bearer ${data.token}`,
    "Content-Type": "application/json",
  };

  const health = http.get(`${BASE_URL}/healthz`);
  check(health, { "healthz 200": (r) => r.status === 200 });

  const budgets = http.get(`${BASE_URL}/api/v1/budgets?limit=20`, { headers });
  check(budgets, { "budgets 200": (r) => r.status === 200 });

  const sinapi = http.get(`${BASE_URL}/api/bases/sinapi/items?q=concreto&limit=20`, { headers });
  check(sinapi, { "sinapi 200 or 404": (r) => r.status === 200 || r.status === 404 });

  sleep(0.5);
}
