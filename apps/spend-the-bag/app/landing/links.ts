// An empty NEXT_PUBLIC_SITE_URL (as copied from .env.example) falls back too: new URL("") throws.
export const SITE_URL = (
  process.env.NEXT_PUBLIC_SITE_URL?.trim() || "https://spend-the-bag.vercel.app"
).replace(/\/+$/, "");
export const REPO_URL = "https://github.com/lpsmurf/spend-the-bag";
/** The app lives on the landing page, in the hero. */
export const APP_PATH = "/#app";
