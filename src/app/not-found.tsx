import type { Metadata } from "next";
import { Emblem } from "@/components/Emblem";

export const metadata: Metadata = {
  title: "Page not found — WHATRDP",
  description: "This page does not exist or has moved.",
  robots: { index: false, follow: false },
};

export default function NotFound() {
  return (
    <section className="not-found" role="main">
      <Emblem className="order-emblem" />
      <p className="session-id">HTTP 404 // NOT FOUND</p>
      <h1>Signal lost.</h1>
      <p>
        The page you requested does not exist or has moved. The catalogue is still live if you came
        for a server.
      </p>
      <div className="hero-actions">
        <a className="button primary" href="/">
          RETURN HOME
        </a>
        <a className="button ghost" href="/#catalogue">
          BROWSE SERVERS
        </a>
      </div>
    </section>
  );
}
