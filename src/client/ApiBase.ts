import { ClientEnv } from "./ClientEnv";

// The account/shop API origin. Keep it configurable so Horizen can use its
// separately hosted API without changing the audience claim.
export function getApiBase() {
  const apiDomain = process.env.API_DOMAIN;
  if (apiDomain) return `https://${apiDomain}`;

  const domainname = getAudience();
  if (domainname === "localhost") {
    return localStorage.getItem("apiHost") ?? "http://localhost:8787";
  }
  return `https://api.${domainname}`;
}

export function getAudience() {
  // The JWT audience remains the site domain, not the API hostname.
  return ClientEnv.jwtAudience();
}
