import type React from "react";
import { useId, useRef, useState } from "react";
import { AsciiField, PixelLogo, ScrambleText } from "@rinci/brand/react";
import { defaultApiBase } from "./config";
import { signInPath } from "./paths";


const REPO_URL = "https://github.com/rinci-labs/hub";
const API_DOCS_URL = `${defaultApiBase.replace(/\/$/, "")}/openapi`;

/** One real request per API, with the shape of the answer. Values are examples. */
const apis = [
  {
    id: "email",
    label: "Email",
    summary: "Queue a transactional email. The hub picks the provider and retries.",
    request: [
      "curl https://hub.rin.ci/api/emails \\",
      '  -H "Authorization: Bearer $HUB_API_KEY" \\',
      '  -H "Content-Type: application/json" \\',
      "  -d '{",
      '    "from": "hello@acme.dev",',
      '    "to": "ada@example.com",',
      '    "subject": "Welcome",',
      '    "text": "Your account is ready."',
      "  }'",
    ],
    response: ["{", '  "id": "email_4c7ffca0",', '  "queued": true', "}"],
  },
  {
    id: "ai",
    label: "AI",
    summary: "One chat API in front of Anthropic, OpenAI-compatible servers and Gemini.",
    request: [
      "curl https://hub.rin.ci/api/ai/chat \\",
      '  -H "Authorization: Bearer $HUB_API_KEY" \\',
      '  -H "Content-Type: application/json" \\',
      "  -d '{",
      '    "model": "anthropic/claude-sonnet-5-5",',
      '    "fallbackModels": ["openai/gpt-5"],',
      '    "prompt": "Summarize this ticket in one line."',
      "  }'",
    ],
    response: [
      "{",
      '  "text": "Checkout fails for saved cards.",',
      '  "provider": "anthropic",',
      '  "usage": { "inputTokens": 412, "outputTokens": 9 },',
      '  "attempts": []',
      "}",
    ],
  },
  {
    id: "workflows",
    label: "Workflows",
    summary: "Chain AI, HTTP and email steps. Run on demand or on a schedule.",
    request: [
      "curl https://hub.rin.ci/api/workflows/$WORKFLOW_ID/runs \\",
      '  -H "Authorization: Bearer $HUB_API_KEY" \\',
      '  -H "Content-Type: application/json" \\',
      "  -d '{",
      '    "input": { "text": "Database is down" },',
      '    "waitMs": 20000',
      "  }'",
    ],
    response: [
      "{",
      '  "status": "succeeded",',
      '  "output": {',
      '    "summary": "Production database outage.",',
      '    "urgent": true',
      "  }",
      "}",
    ],
  },
] as const;

const steps = [
  {
    label: "Queued",
    body: "Email and workflow requests return once the job is on the queue. A worker does the work, so a slow provider never holds up your app.",
  },
  {
    label: "Routed",
    body: "The worker tries the tenant's own providers in priority order, then the platform's when allowed, until one accepts.",
  },
  {
    label: "Recorded",
    body: "Every send, AI call and workflow step is stored with its request id. Failed emails can be resent from the dashboard.",
  },
];

function brandDelay(ms: number) {
  return { "--brand-delay": `${ms}ms` } as React.CSSProperties;
}

function PrimaryLink({ children }: { children: string }) {
  return (
    <a
      className="pixel-type inline-flex items-center justify-center rounded-lg bg-paper px-6 py-3.5 text-[12px] whitespace-nowrap text-ink transition-colors duration-150 hover:bg-signal active:translate-y-px"
      href={signInPath}
    >
      <ScrambleText text={children} />
    </a>
  );
}

function SecondaryLink({ children, href }: { children: string; href: string }) {
  return (
    <a
      className="pixel-type inline-flex items-center justify-center rounded-lg border border-line px-6 py-3.5 text-[12px] whitespace-nowrap text-paper transition-colors duration-150 hover:border-signal hover:text-signal active:translate-y-px"
      href={href}
    >
      {children}
    </a>
  );
}

function CodeLines({ lines, tone }: { lines: readonly string[]; tone: "request" | "response" }) {
  return (
    <pre className="overflow-x-auto px-5 py-5 font-mono text-[12.5px] leading-[1.85] sm:text-[13px]">
      <code>
        {lines.map((line, index) => (
          <span
            className={
              tone === "response" ? "text-signal" : index === 0 ? "text-paper" : "text-dim"
            }
            key={`${index}-${line}`}
          >
            {line}
            {"\n"}
          </span>
        ))}
      </code>
    </pre>
  );
}

/** The three APIs as tabs over one request and its answer. */
function ApiExamples() {
  const [active, setActive] = useState(0);
  const baseId = useId();
  const tabs = useRef<Array<HTMLButtonElement | null>>([]);
  const current = apis[active] ?? apis[0];

  function onKeyDown(event: React.KeyboardEvent) {
    if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
    event.preventDefault();
    const next = (active + (event.key === "ArrowRight" ? 1 : apis.length - 1)) % apis.length;
    setActive(next);
    tabs.current[next]?.focus();
  }

  return (
    <div className="reveal mt-10 overflow-hidden rounded-xl border border-line bg-ink">
      <div
        aria-label="API examples"
        className="flex overflow-x-auto border-b border-line"
        onKeyDown={onKeyDown}
        role="tablist"
      >
        {apis.map((api, index) => {
          const selected = index === active;
          return (
            <button
              aria-controls={`${baseId}-panel`}
              aria-selected={selected}
              className={`-mb-px border-b-2 px-5 py-3.5 text-[14px] font-medium whitespace-nowrap transition-colors duration-150 ${
                selected
                  ? "border-signal text-paper"
                  : "border-transparent text-dim hover:text-paper"
              }`}
              id={`${baseId}-tab-${api.id}`}
              key={api.id}
              onClick={() => setActive(index)}
              ref={(element) => {
                tabs.current[index] = element;
              }}
              role="tab"
              tabIndex={selected ? 0 : -1}
              type="button"
            >
              {api.label}
            </button>
          );
        })}
      </div>
      <div
        aria-labelledby={`${baseId}-tab-${current.id}`}
        id={`${baseId}-panel`}
        role="tabpanel"
        tabIndex={0}
      >
        <p className="border-b border-line px-5 py-4 text-[14px] leading-relaxed text-dim">
          {current.summary}
        </p>
        <div className="grid min-w-0 md:grid-cols-[1.35fr_1fr]">
          <div className="min-w-0">
            <CodeLines lines={current.request} tone="request" />
          </div>
          <div className="min-w-0 border-t border-line bg-ink-2 md:border-t-0 md:border-l">
            <CodeLines lines={current.response} tone="response" />
          </div>
        </div>
      </div>
    </div>
  );
}

export function Landing() {
  return (
    <div className="min-h-[100dvh] bg-ink text-paper">
      <header className="sticky top-0 z-40 border-b border-line bg-ink/85 backdrop-blur-md">
        <div className="mx-auto flex h-14 w-full max-w-6xl items-center justify-between gap-6 px-5 sm:px-8">
          <a className="group flex items-center gap-3" href="#/" aria-label="Rinci Hub home">
            <PixelLogo label="RINCI" mark width={16} />
            <span className="pixel-type text-[12px] text-paper transition-colors group-hover:text-signal">
              Hub
            </span>
          </a>
          <nav aria-label="Main">
            <ul className="flex items-center gap-5 text-[13px] sm:gap-7">
              <li className="hidden sm:block">
                <a className="text-dim transition-colors hover:text-paper" href="#how-it-works">
                  How it works
                </a>
              </li>
              <li>
                <a className="text-paper transition-colors hover:text-signal" href={signInPath}>
                  Sign in
                </a>
              </li>
            </ul>
          </nav>
        </div>
      </header>

      <main id="content">
        <section className="border-b border-line">
          <div className="mx-auto grid w-full max-w-6xl items-center gap-10 px-5 pt-14 pb-16 sm:px-8 md:pt-20 md:pb-20 lg:grid-cols-[1.1fr_0.9fr] lg:gap-16">
            <div>
              <h1
                className="brand-in max-w-[20ch] text-[36px] leading-[1.05] font-medium tracking-tight text-balance sm:text-[44px] lg:text-[50px]"
                style={brandDelay(120)}
              >
                One API for email, AI and workflows.
              </h1>
              <p
                className="brand-in mt-6 max-w-[46ch] text-[16px] leading-relaxed text-dim"
                style={brandDelay(240)}
              >
                Send email, call AI models and run multi-step workflows through one key. Every
                tenant isolated, every call metered.
              </p>
              <div
                className="brand-in mt-9 flex flex-col gap-3 sm:flex-row"
                style={brandDelay(360)}
              >
                <PrimaryLink>Get started</PrimaryLink>
                <SecondaryLink href="#how-it-works">How it works</SecondaryLink>
              </div>
            </div>
            {/* The RINCI mark, drawn live in ASCII by the brand package. */}
            <div
              aria-hidden="true"
              className="brand-in relative h-56 overflow-hidden rounded-2xl border border-line bg-ink-2 sm:h-72 lg:aspect-square lg:h-auto"
              style={brandDelay(200)}
            >
              <AsciiField />
            </div>
          </div>
        </section>

        <section className="border-b border-line bg-ink-2">
          <div className="mx-auto w-full max-w-6xl px-5 py-20 sm:px-8 md:py-24">
            <h2 className="reveal max-w-[22ch] text-[28px] leading-tight font-medium tracking-tight md:text-[36px]">
              Three APIs, one key.
            </h2>
            <p className="reveal mt-4 max-w-[60ch] text-[15px] leading-relaxed text-dim">
              Each key belongs to one tenant and carries its own scopes.
            </p>
            <ApiExamples />
          </div>
        </section>

        <section className="scroll-mt-14 border-b border-line" id="how-it-works">
          <div className="mx-auto w-full max-w-6xl px-5 py-20 sm:px-8 md:py-24">
            <h2 className="reveal max-w-[20ch] text-[28px] leading-tight font-medium tracking-tight md:text-[36px]">
              What happens after the request.
            </h2>
            <dl className="mt-12 border-t border-line">
              {steps.map((step) => (
                <div
                  className="reveal grid gap-2 border-b border-line py-7 md:grid-cols-[14rem_1fr] md:gap-10"
                  key={step.label}
                >
                  <dt className="text-[17px] font-medium text-paper">{step.label}</dt>
                  <dd className="max-w-[62ch] text-[15px] leading-relaxed text-dim">{step.body}</dd>
                </div>
              ))}
            </dl>
          </div>
        </section>

        <section className="border-b border-line bg-ink-2">
          <div className="mx-auto w-full max-w-6xl px-5 py-20 sm:px-8 md:py-24">
            <h2 className="reveal max-w-[20ch] text-[28px] leading-tight font-medium tracking-tight md:text-[36px]">
              Built to host more than one team.
            </h2>
            <div className="mt-12 grid gap-4 md:grid-cols-6">
              <article className="reveal relative overflow-hidden rounded-xl border border-line bg-ink p-7 md:col-span-4 md:p-9">
                <div
                  aria-hidden="true"
                  className="pixel-grid absolute inset-0 opacity-60 [mask-image:linear-gradient(to_left,#000,transparent_70%)]"
                />
                <div className="relative">
                  <h3 className="text-[19px] font-medium text-paper">A tenant for every team</h3>
                  <p className="mt-3 max-w-[48ch] text-[14.5px] leading-relaxed text-dim">
                    Members with roles, verified sender domains, and each team's own email and AI
                    provider keys. Keys, events and logs never cross tenants.
                  </p>
                </div>
              </article>
              <article className="reveal rounded-xl border border-line bg-ink p-7 md:col-span-2">
                <h3 className="text-[19px] font-medium text-paper">Providers fail over</h3>
                <p className="mt-3 text-[14.5px] leading-relaxed text-dim">
                  When a provider is down or rate limited, the next one in line takes the request.
                </p>
              </article>
              <article className="reveal rounded-xl bg-signal p-7 text-ink md:col-span-3 md:p-9">
                <h3 className="text-[19px] font-medium">Usage you can bill from</h3>
                <p className="mt-3 max-w-[44ch] text-[14.5px] leading-relaxed text-ink/80">
                  Emails sent, tokens in and out, cost per model, tasks and workflow runs, recorded
                  per tenant with per-minute and daily limits.
                </p>
              </article>
              <article className="reveal rounded-xl border border-line bg-ink p-7 md:col-span-3 md:p-9">
                <h3 className="text-[19px] font-medium text-paper">Your network stays private</h3>
                <p className="mt-3 max-w-[44ch] text-[14.5px] leading-relaxed text-dim">
                  Tenant webhooks, workflow steps and provider URLs can only reach public
                  addresses. Provider keys are encrypted at rest.
                </p>
              </article>
            </div>
          </div>
        </section>

        <section className="px-5 py-24 text-center sm:px-8 md:py-28">
          <div className="mx-auto w-full max-w-2xl">
            <h2 className="reveal text-[28px] leading-[1.08] font-medium tracking-tight text-balance md:text-[40px]">
              Start with one tenant.
            </h2>
            <p className="reveal mx-auto mt-5 max-w-[44ch] text-[15px] leading-relaxed text-dim">
              Create an account, verify your email, add a tenant and issue its first API key.
            </p>
            <div className="reveal mt-9 flex justify-center">
              <PrimaryLink>Get started</PrimaryLink>
            </div>
          </div>
        </section>
      </main>

      <footer className="border-t border-line">
        <div className="mx-auto flex w-full max-w-6xl flex-col gap-4 px-5 py-8 text-[13px] text-faint sm:flex-row sm:items-center sm:justify-between sm:px-8">
          <a className="pixel-type text-[11px] transition-colors hover:text-paper" href="https://rin.ci">
            RINCI
          </a>
          <ul className="flex flex-wrap gap-x-6 gap-y-2">
            <li>
              <a className="transition-colors hover:text-paper" href={signInPath}>
                Dashboard
              </a>
            </li>
            <li>
              <a className="transition-colors hover:text-paper" href={API_DOCS_URL}>
                API reference
              </a>
            </li>
            <li>
              <a className="transition-colors hover:text-paper" href={REPO_URL}>
                Source
              </a>
            </li>
          </ul>
        </div>
      </footer>
    </div>
  );
}
