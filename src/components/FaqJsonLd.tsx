import { SITE_URL } from "@/lib/site";
import { ANONYMOUS_FAQ_ITEMS, HOME_FAQ_ITEMS } from "@/components/faq-items";

// FAQPage structured data built from the same items the page renders, so the
// markup and the visible content never drift. Answers are text-only; entries
// containing React nodes (links) are reduced to their question and any plain
// text is skipped if it cannot be stringified.
export function FaqJsonLd({ variant = "home" }: { variant?: "home" | "anonymous" }) {
  const items = variant === "anonymous" ? ANONYMOUS_FAQ_ITEMS : HOME_FAQ_ITEMS;

  const mainEntity = items
    .map((item) => {
      if (typeof item.answer !== "string") return null;
      return {
        "@type": "Question",
        name: item.question,
        acceptedAnswer: { "@type": "Answer", text: item.answer },
      };
    })
    .filter((entry): entry is NonNullable<typeof entry> => entry !== null);

  if (mainEntity.length === 0) return null;

  const data = {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    "@id": `${SITE_URL}${variant === "anonymous" ? "/anonymous-vps" : "/"}#faq`,
    mainEntity,
  };

  return (
    <script
      type="application/ld+json"
      // Static, trusted data — not user input.
      dangerouslySetInnerHTML={{ __html: JSON.stringify(data) }}
    />
  );
}
