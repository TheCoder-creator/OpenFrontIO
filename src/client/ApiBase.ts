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

  // Horizen's OpenFront API is hosted separately from the game client.
  // Keep this as the production default so a missing build-time API_DOMAIN
  // cannot silently send requests to the unconfigured api.horizensearch.com.
  if (domainname === "horizensearch.com") {
    return "https://api2.horizensearch.com";
  }

  return `https://api.${domainname}`;
}

export function getAudience() {
  // The JWT audience remains the site domain, not the API hostname.
  return ClientEnv.jwtAudience();
}
