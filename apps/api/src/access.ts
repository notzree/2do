import { createRemoteJWKSet, errors, jwtVerify, type JWTVerifyGetKey } from "jose";
import { appEnvironment } from "./environment.ts";

export type AccessConfig = {
	ACCESS_ISSUER: string;
	ACCESS_AUD: string;
	APP_ENV?: string;
};
let cachedKeys: { issuer: string; keys: JWTVerifyGetKey } | undefined;

export function isLocalDevelopmentRequest(
	request: Request,
	config: Pick<AccessConfig, "APP_ENV">,
): boolean {
	return (
		appEnvironment(config.APP_ENV) === "development" &&
		["localhost", "127.0.0.1", "[::1]"].includes(new URL(request.url).hostname)
	);
}

function signingKeys(issuer: string) {
	if (cachedKeys?.issuer !== issuer) {
		cachedKeys = { issuer, keys: createRemoteJWKSet(new URL("/cdn-cgi/access/certs", issuer)) };
	}
	return cachedKeys.keys;
}

export async function identifySession(
	request: Request,
	config: AccessConfig,
	getKeys = signingKeys,
): Promise<{ identity: string; expires: number | null } | Response> {
	if (isLocalDevelopmentRequest(request, config))
		return { identity: "dev:local", expires: null };
	const issuer = config.ACCESS_ISSUER;
	if (!/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/.test(issuer) || !config.ACCESS_AUD) {
		return Response.json({ error: "Cloudflare Access is not configured" }, { status: 503 });
	}
	const token = request.headers.get("Cf-Access-Jwt-Assertion");
	if (token) {
		try {
			const { payload } = await jwtVerify(token, getKeys(issuer), {
				issuer,
				audience: config.ACCESS_AUD,
				algorithms: ["RS256"],
				requiredClaims: ["sub", "exp"],
			});
			if (typeof payload.sub === "string" && payload.sub.length > 0)
				return { identity: issuer + "/" + payload.sub, expires: payload.exp! * 1000 };
		} catch (error) {
			if (
				!(error instanceof errors.JOSEError) ||
				error instanceof errors.JWKSTimeout ||
				error instanceof errors.JWKSInvalid
			) {
				return Response.json({ error: "Access signing keys unavailable" }, { status: 503 });
			}
		}
	}
	return Response.json({ error: "Sign in with Cloudflare Access" }, { status: 401 });
}

export async function identify(
	request: Request,
	config: AccessConfig,
	getKeys = signingKeys,
): Promise<string | Response> {
	const session = await identifySession(request, config, getKeys);
	return session instanceof Response ? session : session.identity;
}
