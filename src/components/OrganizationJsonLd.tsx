import { SITE_DESCRIPTION, SITE_NAME, SITE_URL } from "@/lib/site";

// Organization + WebSite structured data for rich results. Rendered as a single
// JSON-LD script in the root layout.
export function OrganizationJsonLd() {
  const data = {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "Organization",
        "@id": `${SITE_URL}/#organization`,
        name: SITE_NAME,
        url: SITE_URL,
        logo: `${SITE_URL}/brand/icon-512.png`,
        description: SITE_DESCRIPTION,
        parentOrganization: {
          "@type": "Organization",
          name: "Cyberise",
          url: "https://cyberise.org",
        },
      },
      {
        "@type": "WebSite",
        "@id": `${SITE_URL}/#website`,
        url: SITE_URL,
        name: SITE_NAME,
        description: SITE_DESCRIPTION,
        publisher: { "@id": `${SITE_URL}/#organization` },
      },
    ],
  };

  return (
    <script
      type="application/ld+json"
      // Static, trusted data — not user input.
      dangerouslySetInnerHTML={{ __html: JSON.stringify(data) }}
    />
  );
}
