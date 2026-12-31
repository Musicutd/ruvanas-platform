// Public teaser. Only fixed assets and copy are used by both homepage entries.
export const SHOPPER_HOMEPAGE_REVISION = "REWARDS_TEASER_V2";
export const SHOPPER_HOMEPAGE_PUBLIC_IMAGES = Object.freeze({
  bag: "/images/shopper-homepage/bag.webp"
});
export const SHOPPER_HOMEPAGE_TITLE = "Ruvanas | Shop, Save, Repeat!";
export const SHOPPER_HOMEPAGE_DESCRIPTION = "The Future of rewards is almost here. Discover Ruvanas, coming to Malta and beyond.";

function bagImage(images) {
  const src = images.bag;
  if (!src) return "";
  if (src !== SHOPPER_HOMEPAGE_PUBLIC_IMAGES.bag && !/^data:image\/webp;base64,[A-Za-z0-9+/]+={0,2}$/.test(src)) {
    throw new Error("Homepage images must be embedded reviewed WebP assets or their fixed public copies");
  }
  return `<img src="${src}" width="1254" height="1254" alt="" fetchpriority="high" decoding="async">`;
}

const arrow = '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12h16m-7-7 7 7-7 7"/></svg>';
const globe = '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="9.5"/><ellipse cx="12" cy="12" rx="4" ry="9.5"/><path d="M2.5 12h19"/></svg>';
const bloom = `<svg aria-hidden="true" viewBox="0 0 48 48" fill="currentColor">
  ${Array.from({ length: 10 }, (_, i) => `<rect x="19.7" y="0" width="8.6" height="21.5" rx="4.3" transform="rotate(${i * 36} 24 24)"/>`).join("")}
  <circle cx="24" cy="24" r="7"/>
</svg>`;

// A decorative record and a static waveform. There is no media player.
const wave = `<svg class="rt-wave" aria-hidden="true" viewBox="0 0 320 84" fill="none" stroke="currentColor" stroke-width="3.8" stroke-linecap="round">
  ${[2,5,9,15,7,5,13,22,32,14,24,10,5,13,24,38,21,30,14,6,9,17,11,6,3,7,11,17,31,16,24,10,6,17,8,4,9,15,8,4,2].map((h,i) => `<path d="M${3+i*7.85} ${42-h}v${2*h}"/>`).join("")}
</svg>`;

function popup(id, heading, content) {
  return `<dialog class="rt-popup" id="${id}" aria-labelledby="${id}-title">
    <div class="rt-panel">
      <a class="rt-close" href="#main" aria-label="Close">×</a>
      ${bloom}
      <h2 id="${id}-title">${heading}</h2>
      ${content}
    </div>
  </dialog>`;
}

// This function is also embedded verbatim in the frozen page. Keep it self-contained.
export function initialiseShopperHomepage(root) {
  if (!root) return;
  const radio = root.querySelector("#for-businesses details");
  const signIn = root.querySelector("#sign-in");
  const peek = root.querySelector("#how-it-works");
  const view = root.ownerDocument.defaultView;
  const handleFragment = () => {
    const hash = view.location.hash;
    if (hash === "#for-businesses") radio.open = true;
    const target = hash === "#sign-in" ? signIn : hash === "#how-it-works" ? peek : null;
    for (const dialog of [signIn, peek]) {
      if (dialog !== target && dialog.open) dialog.close();
    }
    if (target && !target.open && typeof target.showModal === "function") target.showModal();
  };
  const handleClick = event => {
    if (event.defaultPrevented || event.button !== 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.target === peek || event.target === signIn) {
      event.target.close();
      return;
    }
    const link = event.target.closest("a");
    if (!link || !root.contains(link)) return;
    const target = link.getAttribute("href");
    if (target === "#for-businesses") radio.open = true;
    if (target === "#sign-in" || target === "#how-it-works") {
      const dialog = target === "#sign-in" ? signIn : peek;
      if (typeof dialog.showModal === "function") {
        event.preventDefault();
        dialog.showModal();
      }
    }
    if (link.classList.contains("rt-close") && link.closest("dialog").open) {
      event.preventDefault();
      link.closest("dialog").close();
    }
  };
  root.addEventListener("click", handleClick);
  if (typeof signIn.showModal === "function") root.setAttribute("data-enhanced", "");
  view.addEventListener("hashchange", handleFragment);
  handleFragment();
  return () => {
    view.removeEventListener("hashchange", handleFragment);
    root.removeAttribute("data-enhanced");
    root.removeEventListener("click", handleClick);
    if (peek.open) peek.close();
    if (signIn.open) signIn.close();
  };
}

const SHOPPER_HOMEPAGE_CSS = `
body {margin:0}
.ruTeaser {
  --ink:#19151e; --purple:#7719ed; --lime:#cafa25; --lilac:#ccb3ff;
  color:var(--ink); font:normal 16px/1.45 "Helvetica Neue",Arial,sans-serif;
  background:radial-gradient(ellipse 52% 56% at 76% 43%,#dcc2ff 0%,#ebddff 52%,transparent 100%),
    linear-gradient(126deg,#fcfaff 10%,#f5f0ff 61%,#faf8ff);
  min-height:100vh; min-height:100svh; overflow:clip; isolation:isolate;
}
.ruTeaser *, .ruTeaser *::before, .ruTeaser *::after {box-sizing:border-box}
.ruTeaser :is(p,h1,h2) {margin:0}
.ruTeaser a {text-decoration:none; color:inherit}
.ruTeaser svg {display:block; width:1.25em; height:1.25em; flex:none}
.ruTeaser :focus-visible {outline:3px solid var(--purple); outline-offset:5px}
.rt-skip {position:absolute;z-index:10;top:-150px;left:1rem;padding:1rem 2rem;border-radius:1rem;background:white}
.rt-skip:focus {top:1rem}
.rt-frame {width:min(87%,1280px);margin:auto}
.rt-header,.rt-header nav,.rt-logo,.rt-entry,.rt-cta,.rt-region,.rt-footer,.rt-footer a {display:flex;align-items:center}
.rt-header,.rt-footer {justify-content:space-between}
.rt-header {padding-top:clamp(22px,3vw,42px)}
.rt-logo {font-weight:700;font-size:clamp(30px,2.7vw,41px);letter-spacing:-.048em;line-height:1;gap:.22em;-webkit-text-stroke:.023em}
.rt-logo svg {width:1.09em;height:1.09em;color:var(--purple)}
.rt-header nav {font-size:clamp(15px,1.15vw,18px);font-weight:600;letter-spacing:-.025em;gap:clamp(22px,3.2vw,52px)}
.rt-entry {gap:12px;border:1.4px solid currentColor;border-radius:80px;padding:12px 23px}
.rt-entry svg {transform:rotate(-45deg);width:1.15em;height:1.15em}
.rt-hero {display:grid;grid-template-columns:52% 48%;align-items:center;padding:clamp(35px,3.8vw,60px) 0 clamp(48px,5.25vw,82px)}
.rt-story {position:relative;z-index:1}
.rt-region {width:fit-content;gap:9px;font-size:clamp(11px,.92vw,14px);text-transform:uppercase;font-weight:700;letter-spacing:.105em}
.rt-region svg {width:1.55em;height:1.55em;color:var(--purple)}
.ruTeaser h1 {
  margin:.23em 0 .52em -.049em; font-weight:700; letter-spacing:-.042em;
  font-size:clamp(1rem,8.45vw,124px);line-height:.96;white-space:nowrap; -webkit-text-stroke:.018em;
}
.ruTeaser h1 span {display:inline-block;position:relative;color:var(--purple)}
.ruTeaser h1 svg {position:absolute;top:108%;left:5%;width:99%;height:.19em;transform:rotate(-2deg)}
.rt-line {font-size:clamp(18px,1.8vw,27px);line-height:1.28;letter-spacing:-.038em; text-wrap:balance}
.ruTeaser .rt-cta {margin-top:clamp(24px,2.4vw,36px);width:fit-content;gap:24px;
  padding:1em 1.5em 1em 1.65em;font-weight:700;font-size:clamp(16px,1.25vw,19px);
  letter-spacing:-.02em;color:white;background:var(--ink);border-radius:80px;line-height:1.25}
.rt-cta svg {color:var(--lime)}
.rt-art {position:relative;display:grid;place-items:center;pointer-events:none}
.rt-art::before {content:"";position:absolute;inset:auto 10% -9% 8%;height:13%;
  background:radial-gradient(closest-side,rgba(87,25,142,.31),transparent);filter:blur(8px)}
.rt-art img {width:90%;height:auto;display:block;transform:rotate(-17deg);position:relative}
.rt-radio {
  position:relative;isolation:isolate;overflow:hidden;display:grid;align-items:center;
  --disc:clamp(48px,4.2vw,64px); --station:clamp(72px,5.8vw,90px); --inset:clamp(25px,2.1vw,34px);
  grid-template-columns:19% minmax(max-content,1fr) minmax(0,1.15fr) var(--disc);gap:0 3%;
  background:#1b1522;color:white;border-radius:clamp(24px,2.3vw,34px);padding:var(--inset) 4% var(--inset) 0;
}
.rt-record {position:absolute;z-index:-1;left:-3.8%;top:0;width:23%;aspect-ratio:1;
  background:repeating-radial-gradient(circle,#120f16 0 2px,#ffffff0d 2px 3px,#0000 3px 4px),
    conic-gradient(from 25deg,#151318,#39323f 25deg,#baaacd 48deg,#29252e 77deg,#17121c 113deg,
      #151219 175deg,#64566c 201deg,#b3a5bf 225deg,#242128 260deg,#151318 320deg);
  border:3px solid #47404d;border-radius:50%;box-shadow:0 0 0 4px #0e0b12,0 0 45px #a559fa85;
  transform:translateY(calc(-50% + var(--station)));display:grid;place-items:center}
.rt-record div {width:44%;aspect-ratio:1;display:grid;place-items:center;border-radius:50%;
  background:var(--lime);color:var(--ink);box-shadow:0 0 0 6px #161219}
.rt-record svg {width:62%;height:auto;transform:rotate(15deg)}
.rt-record div::after {content:"";position:absolute;width:3.3%;aspect-ratio:1;border-radius:50%;background:#c9c4d2}
.rt-station {grid-column:2;min-height:calc(2 * (var(--station) - var(--inset)));display:flex;flex-direction:column;justify-content:center}
.rt-station p:first-child {color:var(--lime);text-transform:uppercase;font-size:11px;letter-spacing:.14em;font-weight:700}
.ruTeaser .rt-station h2 {margin:.13em 0 .16em;font-size:clamp(30px,2.7vw,43px);line-height:1.1;letter-spacing:-.055em}
.rt-station p:last-child {color:#e4dfe8;font-size:clamp(15px,1.2vw,18px);letter-spacing:-.02em}
.ruTeaser .rt-wave {width:100%;height:clamp(70px,5.75vw,94px);color:#bc96fc}
.rt-radio details {grid-column:2/-1}
.rt-radio summary {display:block;list-style:none;color:transparent;font-size:0;cursor:pointer;background:var(--lime);border-radius:50%;
  width:var(--disc);aspect-ratio:1;position:absolute;right:4%;top:calc(var(--station) - var(--disc)/2)}
.rt-radio summary::-webkit-details-marker {display:none}
.rt-radio summary::after,.rt-radio summary::before {content:"";position:absolute;inset:calc(50% - 1.25px) 32%;border-radius:5px;background:var(--ink)}
.rt-radio summary::after {transform:rotate(90deg)}
.rt-radio [open] summary::after {transform:rotate(0deg)}
.rt-radio summary:focus-visible {outline-color:white}
@media (forced-colors:active) {
  .rt-radio summary {border:2px solid ButtonText}
  .rt-radio summary::after,.rt-radio summary::before {border-top:2px solid ButtonText}
}
.rt-radio details p {max-width:62ch;padding-top:22px;line-height:1.55;color:#f3eef9}
.rt-footer {padding:26px 0 30px;color:#625b6b;font-size:14px;letter-spacing:-.01em}
.rt-footer a {gap:7px}
.rt-footer svg {transform:rotate(-90deg);height:1em;width:1em}
.rt-popup {border:0;border-radius:28px;background:#fcfaff;width:min(90%,460px);
  padding:0;color:var(--ink);box-shadow:0 20px 85px #20112d40}
.rt-popup::backdrop {background:#16092382;backdrop-filter:blur(7px)}
.ruTeaser:not([data-enhanced]) .rt-popup:target {display:block;position:fixed;inset:0;margin:auto;z-index:5;height:fit-content;max-height:90vh}
.rt-panel {padding:clamp(26px,4vw,42px)}
.rt-panel>svg {width:46px;height:46px;color:var(--purple)}
.ruTeaser .rt-popup h2 {margin:22px 0 12px;font-size:clamp(29px,4vw,37px);letter-spacing:-.05em;line-height:1.08}
.rt-popup p {font-size:18px;line-height:1.5;letter-spacing:-.02em}
.rt-popup .rt-note {margin-top:1em;font-size:16px;color:#6022a3;font-weight:600}
.rt-close {position:absolute;right:18px;top:18px;border-radius:50%;font-size:28px;line-height:40px;width:40px;text-align:center;background:#eee3fc}
@media (hover:hover) {
  .rt-business:hover,.rt-footer a:hover {color:var(--purple)}
  .rt-entry:hover {background:#fff}
  .ruTeaser .rt-cta:hover {background:#6310c9}
  .rt-cta:hover svg {transform:translateX(4px)}
  .rt-radio summary:hover {background:white}
}
@media (prefers-reduced-motion:no-preference) {
  .rt-entry,.rt-cta,.rt-cta svg,.rt-radio summary,.rt-radio summary::after {transition:transform .22s ease,background .22s ease}
  .rt-logo svg {transition:transform .5s ease}
  .rt-logo:hover svg {transform:rotate(72deg)}
  .rt-art img {animation:rt-arrive .75s ease-out}
  @keyframes rt-arrive {from{transform:translateY(12px) rotate(-11deg)}}
}

@media (min-width:981px) and (min-aspect-ratio:3/2) {
  .rt-header {padding-top:clamp(22px,3.4vh,36px)}
  .rt-hero {padding:clamp(26px,4.4vh,50px) 0 clamp(46px,7.3vh,84px)}
  .rt-art img {width:min(90%,58vh);min-width:75%}
  .ruTeaser h1 {font-size:clamp(7.25vw,13.6vh,8.35vw)}
}
@media (min-width:1470px) and (min-aspect-ratio:3/2) {
  .ruTeaser h1 {font-size:clamp(103px,13.6vh,124px)}
}
@media (max-width:980px) {
  .rt-frame {width:90%}
  .rt-hero {padding:56px 0 64px}
  .rt-art img {width:95%}
  .rt-radio {grid-template-columns:18% minmax(0,1fr) var(--disc);gap:0 4%}
  .ruTeaser .rt-wave {display:none}
  .rt-record {width:28%;left:-9%}
}
@media (max-width:740px), (max-width:900px) and (max-aspect-ratio:4/5) {
  .rt-frame {width:89%;max-width:530px}
  .rt-header {padding-top:20px}
  .rt-header nav {font-size:14px;gap:15px}
  .rt-logo {font-size:28px}
  .rt-entry {padding:9px 16px;gap:7px}
  .rt-hero {grid-template-columns:100%;padding:46px 0 32px;text-align:center;gap:22px}
  .ruTeaser .rt-region,.ruTeaser .rt-cta {margin-inline:auto}
  .ruTeaser h1 {font-size:min(16.3vw,98px);margin:.33em 0 .56em -.045em}
  .rt-line {font-size:clamp(17px,4.7vw,22px)}
  .rt-region {font-size:11px;gap:7px}
  .ruTeaser .rt-cta {font-size:15px;padding:.95em 1.48em;margin-top:22px;gap:17px}
  .rt-art {width:82%;max-width:340px;margin:auto}
  .rt-art::before {bottom:-6%}
  .rt-radio {--disc:42px;--station:73px;--inset:22px;padding:22px 18px 22px 0;grid-template-columns:20% minmax(0,1fr) 40px;gap:0 5%;border-radius:22px}
  .rt-record {width:40%;left:-19%;transform:translateY(calc(-50% + 73px))}
  .rt-record div {width:50%}
  .rt-station p:first-child {font-size:10px;letter-spacing:.1em}
  .ruTeaser .rt-station h2 {font-size:27px}
  .rt-station p:last-child {font-size:14px;max-width:28ch}
  .rt-radio summary {right:16px}
  .rt-radio details p {font-size:15px;line-height:1.5}
  .rt-footer {font-size:13px}
}
@media (max-width:480px) {
  .rt-header nav {font-size:13px;gap:13px}
  .rt-logo {font-size:clamp(21px,6.6vw,27px)}
  .rt-entry {padding:8px 11px;gap:4px}
  .rt-line {letter-spacing:-.04em}
}
@media (max-width:375px) {
  .rt-header nav {gap:10px}
  .rt-entry svg {display:none}
  .rt-hero {padding-top:36px}
  .rt-radio {grid-template-columns:12% minmax(0,1fr) 40px;gap:0 5%}
  .rt-record {left:-27%}
  .ruTeaser .rt-station h2 {font-size:24px}
}
@media (max-width:330px) {
  .rt-header nav {font-size:12px}
  .rt-logo {font-size:20px}
  .rt-entry {padding:8px}
}
`;

export function renderShopperHomepage({ images = {} } = {}) {
  const body = `<div class="ruTeaser" data-shopper-home id="top">
    <a class="rt-skip" href="#main">Skip to content</a>
    <div class="rt-frame">
      <header class="rt-header">
        <a class="rt-logo" href="#top" aria-label="Ruvanas home">${bloom}Ruvanas</a>
        <nav aria-label="Main navigation">
          <a class="rt-business" href="#for-businesses">For businesses</a>
          <a class="rt-entry" href="#sign-in" aria-haspopup="dialog">Sign in ${arrow}</a>
        </nav>
      </header>
      <main id="main">
        <section class="rt-hero" aria-labelledby="rt-title">
          <div class="rt-story">
            <p class="rt-region">${globe} Malta &amp; beyond</p>
            <h1 id="rt-title">Shop, Save,<br> <span>Repeat!<svg aria-hidden="true" viewBox="0 0 400 31" preserveAspectRatio="none"><path fill="currentColor" d="M3 22C80 4 238 -7 349 6c36 4 50 11 48 15-1 4-11 5-23 4C253 13 146 16 15 30 5 31-4 26 3 22Z"/></svg></span></h1>
            <p class="rt-line">The Future of rewards is almost here.</p>
            <a class="rt-cta" href="#how-it-works" aria-haspopup="dialog">Take a peek ${arrow}</a>
          </div>
          <div class="rt-art" aria-hidden="true">${bagImage(images)}</div>
        </section>
        <section id="for-businesses" class="rt-radio" aria-labelledby="radio-title">
          <div class="rt-record" aria-hidden="true"><div>${bloom}</div></div>
          <div class="rt-station">
            <p>For businesses</p>
            <h2 id="radio-title">Retail Radio</h2>
            <p>A new sound for your shop. Coming soon.</p>
          </div>
          ${wave}
          <details>
            <summary>About Retail Radio</summary>
            <p>Give your shop its own station. Mix music with your offers and announcements throughout the day. Retail Radio will be optional. Shops can join Ruvanas Rewards for free.</p>
          </details>
        </section>
      </main>
      <footer class="rt-footer">
        <span>© Ruvanas by 21-Three</span>
        <a href="#top">Back to top ${arrow}</a>
      </footer>
    </div>
    ${popup("how-it-works", "Ruvanas Rewards", `<p>Find a shop you love, choose a voucher and show it at checkout. See your savings add up in your wallet.</p>
      <p class="rt-note">Coming first to Malta, with more countries to follow.</p>`)}
    ${popup("sign-in", "Business sign-in", `<p>Already have a Ruvanas business account? Sign in to your dashboard. Public registration is not open yet.</p>
      <a class="rt-cta" href="/login">Business sign-in ${arrow}</a>`)}
  </div>`;
  const script = `(${initialiseShopperHomepage.toString().replace(/\r\n?/g, "\n")})(document.querySelector('[data-shopper-home]'));`;
  const css = SHOPPER_HOMEPAGE_CSS;
  const html = `<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex,nofollow,noarchive"><title>${SHOPPER_HOMEPAGE_TITLE}</title><meta name="description" content="${SHOPPER_HOMEPAGE_DESCRIPTION}"><style>${css}</style></head><body>${body}<script>${script}</script></body></html>\n`;
  return { html, body, css, script };
}
