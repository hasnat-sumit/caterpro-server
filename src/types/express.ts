// Adds the authenticated user that requireAuth attaches to each request.
// Imported from middleware/auth.ts so builders that type-check from the
// entry file (such as Vercel) include this augmentation.
import type { AuthenticatedUser } from "./auth.js";

declare global {
  namespace Express {
    interface Request {
      authUser?: AuthenticatedUser;
    }
  }
}

export {};
