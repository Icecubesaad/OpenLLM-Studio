import { ButtonLink, Check, MetalCta, Section, SectionTitle, TextLink } from "../components/ui";
import { FAQ, FEATURES, PLANS, type Cell, type Plan } from "../content/plans";
import { ENFORCEMENT_LIVE, VERSION } from "../lib/site";

function CellView({ value }: { value: Cell }) {
  if (value === true) return <Check />;
  if (value === false) {
    return <span className="sr-only">Not included</span>;
  }
  return <span>{value}</span>;
}

function PlanAction({ plan }: { plan: Plan }) {
  if (plan.id === "pro") {
    return <MetalCta href={plan.cta.href} external={plan.cta.external}>{plan.cta.label}</MetalCta>;
  }
  return (
    <ButtonLink href={plan.cta.href} external={plan.cta.external} variant={plan.id === "free" ? "primary" : "secondary"}>
      {plan.cta.label}
    </ButtonLink>
  );
}

function Price({ plan }: { plan: Plan }) {
  return (
    <p className="plan__price">
      {plan.price && <span className="display-sm num">{plan.price}</span>}
      <span className="plan__note">{plan.priceNote}</span>
    </p>
  );
}

export function Pricing() {
  return (
    <>
      <Section>
        <div className="section__head">
          <h1 className="display section__title">Pricing</h1>
          <p className="section__intro">
            Run local models for free. Pay when you need more sessions, compliance exports, shared team policy or single
            sign-on.
          </p>
          {!ENFORCEMENT_LIVE && (
            <p className="notice">
              Every feature is unlocked in version {VERSION}. License limits are not enforced in the current release.
              Commercial use still needs a commercial license; see <TextLink href="#faq">the FAQ</TextLink>.
            </p>
          )}
        </div>
      </Section>

      <Section id="plans">
        <div className="section__head">
          <SectionTitle>Four plans, one evidence format</SectionTitle>
          <p className="section__intro">The free plan covers local use. Paid plans add governance and team controls.</p>
        </div>
        <div className="section__body">
          <div className="plan-heads">
            <span />
            {PLANS.map((plan) => (
              <div key={plan.id}>
                <h3 className="plan__name display-sm">{plan.name}</h3>
                <p className="plan__blurb">{plan.blurb}</p>
                <Price plan={plan} />
                <div className="plan__action"><PlanAction plan={plan} /></div>
              </div>
            ))}
          </div>

          <div className="plan-tables">
            {FEATURES.map((group) => (
              <div key={group.title}>
                <h3 className="plan__group">{group.title}</h3>
                <table className="table">
                  <caption>{group.title} by plan</caption>
                  <thead>
                    <tr>
                      <th scope="col">Feature</th>
                      {PLANS.map((plan) => <th key={plan.id} scope="col">{plan.name}</th>)}
                    </tr>
                  </thead>
                  <tbody>
                    {group.rows.map((row) => (
                      <tr key={row.label}>
                        <th scope="row">{row.label}</th>
                        {row.values.map((value, index) => (
                          <td key={PLANS[index].id}><CellView value={value} /></td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ))}
            <table className="table">
              <caption>Seats by plan</caption>
              <thead><tr><th scope="col">Feature</th>{PLANS.map((plan) => <th key={plan.id} scope="col">{plan.name}</th>)}</tr></thead>
              <tbody>
                <tr>
                  <th scope="row">Seats</th>
                  <td>1</td>
                  <td>Set by your license</td>
                  <td>Set by your license</td>
                  <td>Set by your license</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </Section>

      <Section id="faq">
        <div className="split">
          <div>
            <SectionTitle>Questions from procurement</SectionTitle>
            <p className="section__intro">
              Short answers about seats, offline use, data and licensing. For a security review, start with the{" "}
              <TextLink href="/security">Security and privacy</TextLink> page.
            </p>
          </div>
          <dl className="ruled">
            {FAQ.map((item) => (
              <details key={item.q} className="faq">
                <summary>{item.q}</summary>
                <p>{item.a}</p>
              </details>
            ))}
          </dl>
        </div>
      </Section>
    </>
  );
}
