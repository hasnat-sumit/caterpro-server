import type { Request, RequestHandler } from "express";
import { createRemoteJWKSet, jwtVerify } from "jose";
import type { Db } from "mongodb";
import { getAuthBaseURL } from "../auth.js";
import { userIdFilter } from "../db/userIds.js";
import type { StoredAuthUser, UserRole } from "../types/auth.js";
import { isUserRole } from "../types/auth.js";
// Loads the Express Request.authUser type augmentation for every route.
import "../types/express.js";

// Tokens are issued for BETTER_AUTH_URL (the public auth origin, which in
// production is the client site proxying /api/auth). The signing keys are
// read straight from this API to avoid a round trip through that proxy.
const authBaseURL = getAuthBaseURL();
const jwks = createRemoteJWKSet(
  new URL("/api/auth/jwks", process.env.API_PUBLIC_URL || authBaseURL),
);

export type ResourceScope = {
  ownerId: string;
  assignedManagerId: string;
};

export type ResourceScopeResolver = (
  request: Request,
) => Promise<ResourceScope | null>;

export type AuthMiddleware = ReturnType<typeof createAuthMiddleware>;

export function createAuthMiddleware(database: Db) {
  const requireAuth: RequestHandler = async (request, response, next) => {
    const authorization = request.get("authorization");
    const bearerMatch = authorization?.match(/^Bearer\s+(\S+)$/i);
    if (!bearerMatch) {
      response.status(401).json({
        success: false,
        message: "Authentication required",
      });
      return;
    }

    let subject: string;
    try {
      const { payload } = await jwtVerify(bearerMatch[1], jwks, {
        issuer: authBaseURL,
        audience: authBaseURL,
        algorithms: ["EdDSA"],
      });

      if (typeof payload.sub !== "string" || typeof payload.exp !== "number") {
        response.status(401).json({
          success: false,
          message: "Invalid or expired authentication token",
        });
        return;
      }

      subject = payload.sub;
    } catch {
      response.status(401).json({
        success: false,
        message: "Invalid or expired authentication token",
      });
      return;
    }

    let user: StoredAuthUser | null;
    try {
      user = await database.collection<StoredAuthUser>("user").findOne(
        userIdFilter(subject),
        { projection: { id: 1, _id: 1, name: 1, email: 1, role: 1, banned: 1 } },
      );
    } catch (error) {
      next(error);
      return;
    }

    if (!user) {
      response.status(401).json({
        success: false,
        message: "Authenticated user no longer exists",
      });
      return;
    }

    if (user.banned) {
      response.status(403).json({
        success: false,
        message: "This account is inactive",
      });
      return;
    }

    const role = user.role ?? "customer";
    if (!isUserRole(role)) {
      response.status(403).json({
        success: false,
        message: "User role is not authorized",
      });
      return;
    }

    request.authUser = {
      id: user.id ?? subject,
      name: user.name ?? "",
      email: user.email ?? "",
      role,
    };
    next();
  };

  function requireRole(...allowedRoles: UserRole[]): RequestHandler {
    return (request, response, next) => {
      if (!request.authUser) {
        response.status(401).json({
          success: false,
          message: "Authentication required",
        });
        return;
      }

      if (!allowedRoles.includes(request.authUser.role)) {
        response.status(403).json({
          success: false,
          message: "Insufficient permissions",
        });
        return;
      }

      next();
    };
  }

  function requireResourceAccess(
    resolveScope: ResourceScopeResolver,
  ): RequestHandler {
    // Resolve ownership and assignment from the stored resource, not request data.
    return async (request, response, next) => {
      const user = request.authUser;
      if (!user) {
        response.status(401).json({
          success: false,
          message: "Authentication required",
        });
        return;
      }

      let scope: ResourceScope | null;
      try {
        scope = await resolveScope(request);
      } catch (error) {
        next(error);
        return;
      }

      if (!scope) {
        response.status(403).json({
          success: false,
          message: "Insufficient permissions",
        });
        return;
      }

      const permitted =
        user.role === "admin" ||
        (user.role === "customer" && scope.ownerId === user.id) ||
        (user.role === "catering_manager" &&
          scope.assignedManagerId === user.id);

      if (!permitted) {
        response.status(403).json({
          success: false,
          message: "Insufficient permissions",
        });
        return;
      }

      next();
    };
  }

  return { requireAuth, requireRole, requireResourceAccess };
}
