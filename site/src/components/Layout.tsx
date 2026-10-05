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

const navLink = "rounded-full px-4 py-2 text-[14.5px] font-medium transition-colors";

function Nav({ current }: { current: PageId }) {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  return (
    <header className="sticky top-0 z-40 px-3 pt-3 sm:px-6 sm:pt-4">
      <div className="mx-auto w-full max-w-[1240px]">
        <div className="flex h-16 items-center justify-between rounded-full border border-white/[0.08] bg-[rgba(26,26,24,0.74)] pl-5 pr-2.5 shadow-[inset_0_1px_0_rgba(250,249,245,0.06),0_18px_40px_-22px_rgba(0,0,0,0.8)] backdrop-blur-xl sm:pl-6">
          <a href="/" aria-label="OpenLLM Studio home" className="rounded-full">
            <Wordmark />
          </a>

          <nav aria-label="Main" className="hidden items-center gap-1 md:flex">
            {NAV.map((item) => (
              <a
                key={item.id}
                href={item.href}
                aria-current={current === item.id ? "page" : undefined}
                className={cx(
                  navLink,
                  current === item.id ? "bg-coral/[0.14] text-[#f0c1b0]" : "text-ink-muted hover:bg-white/[0.06] hover:text-ink",
                )}
              >
                {item.label}
              </a>
            ))}
            <a
              href={LINKS.repo}
              target="_blank"
              rel="noopener noreferrer"
              className={cx(navLink, "text-ink-muted hover:bg-white/[0.06] hover:text-ink")}
            >
              GitHub
            </a>
            <ButtonLink href="/download" size="sm" className="ml-2">
              Download
            </ButtonLink>
          </nav>

          <button
            type="button"
            className="flex h-11 w-11 items-center justify-center rounded-full bg-white/[0.06] text-ink-soft transition-colors hover:bg-white/[0.1] md:hidden"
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

        <nav
          id="mobile-nav"
          aria-label="Main"
          hidden={!open}
          className="panel mt-2 p-2 md:hidden"
        >
          <ul className="space-y-0.5">
            {[...NAV.map((item) => ({ ...item, external: false })), { id: "github" as const, label: "GitHub", href: LINKS.repo, external: true }].map((item) => (
              <li key={item.id}>
                <a
                  href={item.href}
                  {...(item.external ? { target: "_blank", rel: "noopener noreferrer" } : {})}
                  aria-current={current === item.id ? "page" : undefined}
                  className="row-soft block px-4 py-3 text-[16px] font-medium text-ink-soft aria-[current=page]:bg-coral/[0.14] aria-[current=page]:text-[#f0c1b0]"
                >
                  {item.label}
                </a>
              </li>
            ))}
          </ul>
        </nav>
      </div>
    </header>
  );
}

function Footer() {
  const column = "space-y-3 text-[15px]";
  const link = "text-ink-muted transition-colors hover:text-ink";
  const heading = "mb-4 text-[14px] font-semibold text-ink";
  return (
    <footer className="px-3 pb-3 pt-10 sm:px-6 sm:pb-6">
      <div className="mx-auto max-w-[1320px] rounded-[32px] border border-white/[0.05] bg-[linear-gradient(180deg,rgba(37,35,32,0.5)_0%,rgba(26,26,24,0.7)_100%)] shadow-[inset_0_1px_0_rgba(250,249,245,0.05)] sm:rounded-[44px]">
        <div className="mx-auto grid w-full max-w-page gap-10 px-5 py-14 sm:px-8 md:grid-cols-[1.5fr_1fr_1fr_1fr]">
          <div className="max-w-xs">
            <Wordmark />
            <p className="mt-5 text-[15px] leading-[1.65] text-ink-muted">
              A local ecosystem for open-source models: a runtime, a model library, chat, and a coding agent you can supervise.
            </p>
          </div>
          <nav aria-label="Product">
            <h2 className={heading}>Product</h2>
            <ul className={column}>
              <li><a className={link} href="/download">Download</a></li>
              <li><a className={link} href="/pricing">Pricing</a></li>
              <li><a className={link} href="/security">Security and privacy</a></li>
            </ul>
          </nav>
          <nav aria-label="Project">
            <h2 className={heading}>Project</h2>
            <ul className={column}>
              <li><a className={link} href={LINKS.repo} target="_blank" rel="noopener noreferrer">GitHub</a></li>
              <li><a className={link} href={LINKS.allReleases} target="_blank" rel="noopener noreferrer">Releases</a></li>
              <li><a className={link} href={LINKS.changelog} target="_blank" rel="noopener noreferrer">Changelog</a></li>
              <li><a className={link} href={LINKS.reportVulnerability} target="_blank" rel="noopener noreferrer">Report a vulnerability</a></li>
            </ul>
          </nav>
          <nav aria-label="Legal">
            <h2 className={heading}>License</h2>
            <ul className={column}>
              <li><a className={link} href={LINKS.license} target="_blank" rel="noopener noreferrer">Business Source License 1.1</a></li>
            </ul>
          </nav>
        </div>
        <p className="mx-auto w-full max-w-page px-5 pb-8 text-[14px] text-ink-muted sm:px-8">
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
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-full focus:bg-coral focus:px-5 focus:py-2.5 focus:font-medium focus:text-coral-ink"
      >
        Skip to content
      </a>
      <div className="relative">
        {/* Warm ambient light behind the nav and the top of every page. */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 h-[900px] bg-[radial-gradient(55%_55%_at_74%_22%,rgba(193,95,60,0.22),transparent_70%),radial-gradient(42%_45%_at_6%_4%,rgba(193,95,60,0.11),transparent_72%)]"
        />
        <div className="relative">
          <Nav current={current} />
          <main id="main">{children}</main>
        </div>
      </div>
      <Footer />
    </>
  );
}
