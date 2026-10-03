import { Check, ButtonLink, MetalCta, Section, TextLink, cx } from "../components/ui";
import { FAQ, FEATURES, PLANS, type Cell, type Plan } from "../content/plans";
import { ENFORCEMENT_LIVE, VERSION } from "../lib/site";

function CellView({ value }: { value: Cell }) {
  if (value === true) return <Check />;
  if (value === false) {
    return (
      <>
        <span aria-hidden="true" className="text-ink-faint">
          –
        </span>
        <span className="sr-only">Not included</span>
      </>
    );
  }
  return <span className="text-[14px] text-ink-soft">{value}</span>;
}

function PlanAction({ plan }: { plan: Plan }) {
  if (plan.id === "pro") {
    return (
      <MetalCta href={plan.cta.href} external={plan.cta.external}>
        {plan.cta.label}
      </MetalCta>
    );
  }
  return (
    <ButtonLink href={plan.cta.href} external={plan.cta.external} variant={plan.id === "free" ? "primary" : "secondary"} size="lg">
      {plan.cta.label}
    </ButtonLink>
  );
}

function Price({ plan }: { plan: Plan }) {
  return (
    <p className="mt-4 flex h-10 flex-wrap items-center">
      {plan.price && <span className="display-sm num mr-2 text-[28px] text-ink">{plan.price}</span>}
      <span className="text-[14px] text-ink-muted">{plan.priceNote}</span>
    </p>
  );
}

export function Pricing() {
  return (
    <>
      <section>
        <div className="mx-auto w-full max-w-page px-5 pb-12 pt-14 sm:px-8 lg:pt-20">
          <h1 className="display text-[clamp(40px,5.6vw,68px)] leading-[1] text-ink">Pricing</h1>
          <p className="mt-5 max-w-prose text-[18px] text-ink-soft">
            Run local models for free. Pay when you need cloud providers, compliance exports, shared team policy or single sign-on.
          </p>
          {!ENFORCEMENT_LIVE && (
            <div className="mt-8 max-w-3xl rounded-control border border-coral/30 bg-coral-tint p-4 text-[15px] text-ink-soft">
              <p className="font-medium text-ink">Every feature is unlocked in version {VERSION}.</p>
              <p className="mt-1 text-ink-muted">
                License limits aren’t enforced in the current release, so everything below works on the free plan today. The limits take
                effect when enforcement is switched on. Commercial use still needs a commercial license; see <TextLink href="#faq">the FAQ</TextLink>.
              </p>
            </div>
          )}
        </div>
      </section>

      <section aria-label="Plans" className="border-t border-canvas-hairline">
        <div className="mx-auto w-full max-w-page px-5 py-14 sm:px-8">
          {/* Wide screens: one comparison table. */}
          <div className="hidden lg:block">
            <table className="w-full border-collapse text-left">
              <caption className="sr-only">Compare Free, Pro, Team and Enterprise plans</caption>
              <thead>
                <tr>
                  <td className="w-[30%]" />
                  {PLANS.map((plan) => (
                    <th key={plan.id} scope="col" className="w-[17.5%] pb-8 pr-6 align-top font-normal">
                      <h2 className="display-sm text-[24px] text-ink">{plan.name}</h2>
                      <p className="mt-1 min-h-[5.1rem] text-[14px] text-ink-muted">{plan.blurb}</p>
                      <Price plan={plan} />
                      <div className="mt-5 flex">
                        <PlanAction plan={plan} />
                      </div>
                    </th>
                  ))}
                </tr>
              </thead>
              {FEATURES.map((group) => (
                <tbody key={group.title}>
                  <tr>
                    <th scope="colgroup" colSpan={5} className="border-b border-canvas-hairline-strong pb-2 pt-10 text-[14px] font-medium text-ink">
                      {group.title}
                    </th>
                  </tr>
                  {group.rows.map((row) => (
                    <tr key={row.label} className="border-b border-canvas-hairline">
                      <th scope="row" className="py-3.5 pr-6 text-[14px] font-normal text-ink-soft">
                        {row.label}
                      </th>
                      {row.values.map((value, index) => (
                        <td key={PLANS[index].id} className="py-3.5 pr-6">
                          <CellView value={value} />
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              ))}
              <tbody>
                <tr className="border-b border-canvas-hairline">
                  <th scope="row" className="py-3.5 pr-6 text-[14px] font-normal text-ink-soft">
                    Seats
                  </th>
                  <td className="py-3.5 pr-6 text-[14px] text-ink-soft">1</td>
                  {[1, 2, 3].map((key) => (
                    <td key={key} className="py-3.5 pr-6 text-[14px] text-ink-soft">
                      Set by your license
                    </td>
                  ))}
                </tr>
              </tbody>
            </table>
          </div>

          {/* Narrow screens: one block per plan. */}
          <div className="hairline-y lg:hidden">
            {PLANS.map((plan, planIndex) => (
              <article key={plan.id} className={cx("py-10", planIndex === 0 && "pt-0")}>
                <h2 className="display-sm text-[26px] text-ink">{plan.name}</h2>
                <p className="mt-1 text-[15px] text-ink-muted">{plan.blurb}</p>
                <Price plan={plan} />
                <div className="mt-5">
                  <PlanAction plan={plan} />
                </div>
                <ul className="mt-6 space-y-2.5">
                  {FEATURES.flatMap((group) => group.rows)
                    .filter((row) => row.values[planIndex] !== false)
                    .map((row) => (
                      <li key={row.label} className="flex gap-3 text-[15px] text-ink-soft">
                        <span className="mt-[3px] flex-none">
                          <Check />
                        </span>
                        <span>
                          {row.label}
                          {typeof row.values[planIndex] === "string" && <span className="text-ink-muted">: {row.values[planIndex]}</span>}
                        </span>
                      </li>
                    ))}
                </ul>
              </article>
            ))}
          </div>
        </div>
      </section>

      <Section id="faq">
        <div className="grid grid-cols-1 gap-12 lg:grid-cols-12">
          <div className="lg:col-span-4">
            <h2 className="display text-[clamp(30px,4vw,46px)] leading-[1.04] text-ink">Questions from procurement</h2>
            <p className="mt-5 max-w-prose text-[16px] text-ink-muted">
              Short answers about seats, offline use, data and licensing. For a security review, start with the{" "}
              <TextLink href="/security">Security and privacy</TextLink> page.
            </p>
          </div>
          <div className="lg:col-span-8">
            <div className="border-t border-canvas-hairline">
              {FAQ.map((item) => (
                <details key={item.q} className="group border-b border-canvas-hairline">
                  <summary className="flex cursor-pointer list-none items-center justify-between gap-6 py-5 text-[17px] font-medium text-ink [&::-webkit-details-marker]:hidden">
                    {item.q}
                    <svg
                      width="16"
                      height="16"
                      viewBox="0 0 16 16"
                      fill="none"
                      aria-hidden="true"
                      className="flex-none text-ink-muted transition-transform group-open:rotate-45"
                    >
                      <path d="M8 3v10M3 8h10" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
                    </svg>
                  </summary>
                  <p className="max-w-prose pb-6 text-[16px] text-ink-muted">{item.a}</p>
                </details>
              ))}
            </div>
          </div>
        </div>
      </Section>
    </>
  );
}
