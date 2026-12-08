// A website the user manages
export type Site = {
  id: string;
  name: string;
  domain: string;
  status: "published" | "draft" | "archived";
  thumbnail: string;          // URL to a site screenshot/preview image
  description: string;        // Short tagline, e.g. "Portfolio site for Jane"
  pagesCount: number;         // Number of pages in this site
  updatedAt: string;          // ISO 8601 date string
  createdAt: string;
};






// A page within a website
export type SitePage = {
  id: string;
  siteId: string;
  title: string;              // Display name, e.g. "About Us"
  slug: string;               // URL path, e.g. "/about", "/", "/faq"
  status: "published" | "draft";
  chatId: string;             // Links to /dashboard/chat/[id]
  updatedAt: string;
  createdAt: string;
};







