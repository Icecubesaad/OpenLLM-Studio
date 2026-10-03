import { useEffect, useState, type ReactNode } from "react";
import { Wordmark } from "./Brand";
import { ButtonLink, cx } from "./ui";
import { LINKS, VERSION } from "../lib/site";

export type PageId = "home" | "pricing" | "download" | "security";

const NAV: Array<{ id: PageId; label: string; href: string }> = [
  { id: "pricing", label: "Pricing", href: "/pricing" },
  { id: "download", label: "Download", href: "/download" },
  { id: "security", label: "Security and privacy", href: "/security" },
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
    <header className="sticky top-0 z-40 border-b border-canvas-hairline bg-canvas/90 backdrop-blur-xs">
      <div className="mx-auto flex h-16 w-full max-w-page items-center justify-between px-5 sm:px-8">
        <a href="/" aria-label="OpenLLM Studio home" className="rounded-control">
          <Wordmark />
        </a>

        <nav aria-label="Main" className="hidden items-center gap-1 md:flex">
          {NAV.map((item) => (
            <a
              key={item.id}
              href={item.href}
              aria-current={current === item.id ? "page" : undefined}
              className={cx(
                "rounded-control px-3 py-2 text-[14px] transition-colors hover:text-ink",
                current === item.id ? "text-ink" : "text-ink-muted",
              )}
            >
              {item.label}
            </a>
          ))}
          <a
            href={LINKS.repo}
            target="_blank"
            rel="noopener noreferrer"
            className="rounded-control px-3 py-2 text-[14px] text-ink-muted transition-colors hover:text-ink"
          >
            GitHub
          </a>
          <ButtonLink href="/download" className="ml-3">
            Download
          </ButtonLink>
        </nav>

        <button
          type="button"
          className="flex h-10 w-10 items-center justify-center rounded-control border border-canvas-hairline-strong text-ink-soft md:hidden"
          aria-expanded={open}
          aria-controls="mobile-nav"
          aria-label={open ? "Close menu" : "Open menu"}
          onClick={() => setOpen((value) => !value)}
        >
          <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true">
            {open ? (
              <path d="M4 4l10 10M14 4L4 14" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
            ) : (
              <path d="M3 5.5h12M3 9h12M3 12.5h12" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
            )}
          </svg>
        </button>
      </div>

      <nav
        id="mobile-nav"
        aria-label="Main"
        hidden={!open}
        className="border-t border-canvas-hairline bg-canvas-raised px-5 py-3 md:hidden"
      >
        <ul className="hairline-y">
          {NAV.map((item) => (
            <li key={item.id}>
              <a
                href={item.href}
                aria-current={current === item.id ? "page" : undefined}
                className="block py-3 text-[16px] text-ink-soft aria-[current=page]:text-coral"
              >
                {item.label}
              </a>
            </li>
          ))}
          <li>
            <a href={LINKS.repo} target="_blank" rel="noopener noreferrer" className="block py-3 text-[16px] text-ink-soft">
              GitHub
            </a>
          </li>
        </ul>
      </nav>
    </header>
  );
}

function Footer() {
  const column = "space-y-2.5 text-[14px]";
  const link = "text-ink-muted transition-colors hover:text-ink";
  return (
    <footer className="border-t border-canvas-hairline bg-canvas-raised">
      <div className="mx-auto grid w-full max-w-page gap-10 px-5 py-14 sm:px-8 md:grid-cols-[1.4fr_1fr_1fr_1fr]">
        <div className="max-w-xs">
          <Wordmark />
          <p className="mt-4 text-[14px] text-ink-muted">
            A local ecosystem for open-source models: a runtime, a model library, chat, and a coding agent you can supervise.
          </p>
        </div>
        <nav aria-label="Product">
          <h2 className="mb-3 text-[13px] font-medium text-ink-soft">Product</h2>
          <ul className={column}>
            <li><a className={link} href="/download">Download</a></li>
            <li><a className={link} href="/pricing">Pricing</a></li>
            <li><a className={link} href="/security">Security and privacy</a></li>
          </ul>
        </nav>
        <nav aria-label="Project">
          <h2 className="mb-3 text-[13px] font-medium text-ink-soft">Project</h2>
          <ul className={column}>
            <li><a className={link} href={LINKS.repo} target="_blank" rel="noopener noreferrer">GitHub</a></li>
            <li><a className={link} href={LINKS.allReleases} target="_blank" rel="noopener noreferrer">Releases</a></li>
            <li><a className={link} href={LINKS.changelog} target="_blank" rel="noopener noreferrer">Changelog</a></li>
            <li><a className={link} href={LINKS.reportVulnerability} target="_blank" rel="noopener noreferrer">Report a vulnerability</a></li>
          </ul>
        </nav>
        <nav aria-label="Legal">
          <h2 className="mb-3 text-[13px] font-medium text-ink-soft">License</h2>
          <ul className={column}>
            <li><a className={link} href={LINKS.license} target="_blank" rel="noopener noreferrer">Business Source License 1.1</a></li>
          </ul>
        </nav>
      </div>
      <div className="border-t border-canvas-hairline">
        <p className="mx-auto w-full max-w-page px-5 py-5 text-[13px] text-ink-muted sm:px-8">
          <span className="num">Version {VERSION}.</span> OpenLLM Studio runs open-source models; each model keeps its own license.
        </p>
      </div>
    </footer>
  );
}

export function Layout({ current, children }: { current: PageId; children: ReactNode }) {
  return (
    <>
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-control focus:bg-coral focus:px-4 focus:py-2 focus:text-coral-ink"
      >
        Skip to content
      </a>
      <Nav current={current} />
      <main id="main">{children}</main>
      <Footer />
    </>
  );
}
