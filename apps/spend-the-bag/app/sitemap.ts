import type { MetadataRoute } from "next";
import { SITE_URL } from "./landing/links";

export default function sitemap(): MetadataRoute.Sitemap {
  // The app lives on the landing page, so there is one page to list.
  return [{ url: `${SITE_URL}/` }];
}
