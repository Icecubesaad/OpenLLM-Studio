import { useEffect, useState, type ReactNode } from "react";
import { Wordmark } from "./Brand";
import { ButtonLink, cx } from "./ui";
import { LINKS, VERSION } from "../lib/site";

export type PageId = "home" | "pricing" | "download" | "security" | "enterprise";

const NAV: Array<{ id: PageId; label: string; href: string }> = [
  { id: "home", label: "Evidence", href: "/" },
  { id: "pricing", label: "Pricing", href: "/pricing" },
  { id: "download", label: "Download", href: "/download" },
  { id: "security", label: "Security", href: "/security" },
  { id: "enterprise", label: "Design partners", href: "/enterprise" },
];

function Nav({ current }: { current: PageId }) {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  return (
    <header className="nav">
      <div className="wrap nav__inner">
        <a href="/" aria-label="OpenLLM Studio home" className="brand">
          <Wordmark />
        </a>
        <nav aria-label="Main" className="nav__links">
          {NAV.filter((item) => item.id !== "home").map((item) => (
            <a
              key={item.id}
              href={item.href}
              aria-current={current === item.id ? "page" : undefined}
              className="nav__link"
            >
              {item.label}
            </a>
          ))}
          <a href={LINKS.repo} target="_blank" rel="noopener noreferrer" className="nav__link">
            GitHub
          </a>
          <ButtonLink href="/enterprise" size="sm" variant="secondary">
            Apply as a design partner
          </ButtonLink>
          <ButtonLink href="/download" size="sm">
            Download
          </ButtonLink>
        </nav>
        <button
          type="button"
          className="nav__toggle"
          aria-expanded={open}
          aria-controls="mobile-nav"
          aria-label={open ? "Close menu" : "Open menu"}
          onClick={() => setOpen((value) => !value)}
        >
          <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true">
            {open ? (
              <path d="M4 4l10 10M14 4L4 14" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
            ) : (
              <path d="M3 5.5h12M3 9h12M3 12.5h12" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
            )}
          </svg>
        </button>
      </div>
      <nav id="mobile-nav" aria-label="Main" hidden={!open} className="nav__sheet">
        <div className="wrap">
          {[...NAV.filter((item) => item.id !== "home"), { id: "github" as const, label: "GitHub", href: LINKS.repo }].map((item) => (
            <a
              key={item.id}
              href={item.href}
              {...(item.id === "github" ? { target: "_blank", rel: "noopener noreferrer" } : {})}
              aria-current={item.id === current ? "page" : undefined}
            >
              {item.label}
            </a>
          ))}
        </div>
      </nav>
    </header>
  );
}

function Footer() {
  return (
    <footer className="footer">
      <div className="wrap">
        <div className="footer__grid">
          <div>
            <Wordmark />
            <p className="section__intro footer__desc">
              Device-generated evidence for private AI. Receipts, a signed passport and a check you can run yourself.
            </p>
          </div>
          <nav aria-label="Product">
            <p className="footer__title">Product</p>
            <ul className="footer__list">
              <li><a href="/download">Download</a></li>
              <li><a href="/pricing">Pricing</a></li>
              <li><a href="/security">Security and privacy</a></li>
              <li><a href="/enterprise">Design-partner application</a></li>
            </ul>
          </nav>
          <nav aria-label="Project">
            <p className="footer__title">Project</p>
            <ul className="footer__list">
              <li><a href={LINKS.repo} target="_blank" rel="noopener noreferrer">GitHub</a></li>
              <li><a href={LINKS.allReleases} target="_blank" rel="noopener noreferrer">Releases</a></li>
              <li><a href={LINKS.changelog} target="_blank" rel="noopener noreferrer">Changelog</a></li>
              <li><a href={LINKS.reportVulnerability} target="_blank" rel="noopener noreferrer">Report a vulnerability</a></li>
            </ul>
          </nav>
          <nav aria-label="License">
            <p className="footer__title">License</p>
            <ul className="footer__list">
              <li><a href={LINKS.license} target="_blank" rel="noopener noreferrer">Business Source License 1.1</a></li>
            </ul>
          </nav>
        </div>
        <p className="footer__legal">
          <span className="num">Version {VERSION}.</span>
          <span>Not a certification. Evidence is generated by your device and checked by you.</span>
          <a href={LINKS.repo} target="_blank" rel="noopener noreferrer">Source</a>
        </p>
      </div>
    </footer>
  );
}

export function Layout({ current, children }: { current: PageId; children: ReactNode }) {
  return (
    <>
      <a href="#main" className={cx("skip-link")}>
        Skip to content
      </a>
      <Nav current={current} />
      <main id="main">{children}</main>
      <Footer />
    </>
  );
}
