/**
 * schema.org JSON-LD for the landing (the web app) and each game page (a VideoGame with its author, code licence and
 * price). Prices are given in CKB, the currency every payment is made in; the description says how the site shows
 * them in dollars on this network.
 */
import { formatCkb, type GamePublic } from "@ownd/core";
import { CHAIN, DISPLAY_RATE, IS_MAINNET, NETWORK_RULES, rateNote } from "./env";
import { centsPerMinute, dollars, REPO_URL, SITE_URL, TAGLINE } from "./site";

type Json = Record<string, unknown>;

/** "300" for 30,000,000,000 shannons: a plain decimal number of CKB, as schema.org prices are written. */
function ckbNumber(shannons: string): string {
  return formatCkb(BigInt(shannons)).replace(/ CKB$/, "");
}

function moneyNote(): string {
  const shown = DISPLAY_RATE.kind === "demo" ? "at a fixed 1 CKB = 1 cent" : `at ${rateNote()}`;
  return IS_MAINNET
    ? `Payments are real CKB on ${CHAIN.label}, shown in dollars ${shown}.`
    : `Payments are test CKB on ${CHAIN.label}${NETWORK_RULES.sponsor ? " from Ownd's sponsor, so there is nothing to buy" : ""}; the site shows them in dollars ${shown}.`;
}

export function siteJsonLd(): Json {
  return {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "WebApplication",
        "@id": `${SITE_URL}/#app`,
        name: "Ownd",
        url: `${SITE_URL}/`,
        description: `${TAGLINE} A play page and small store for short web games: the first 10 minutes of each game are free, then the page pays per minute of play over the Fiber Network until the payments reach the game's price, and the player's own key mints an ownership licence (a Spore) on CKB.`,
        applicationCategory: "GameApplication",
        operatingSystem: "Any (a modern web browser; nothing to install)",
        offers: {
          "@type": "Offer",
          price: "0",
          priceCurrency: "CKB",
          description: `The first 10 minutes of every game are free. After that each minute of play is paid as it is played, and the total never exceeds the game's price, at which point the player owns it. ${moneyNote()}`,
        },
        license: `${REPO_URL}/blob/main/LICENSE`,
      },
      {
        "@type": "SoftwareSourceCode",
        "@id": `${SITE_URL}/#source`,
        name: "Ownd",
        codeRepository: REPO_URL,
        programmingLanguage: "TypeScript",
        license: `${REPO_URL}/blob/main/LICENSE`,
        description: "Source-available under the Ownd Community License 1.0.",
      },
    ],
  };
}

export function gameJsonLd(g: GamePublic): Json {
  return {
    "@context": "https://schema.org",
    "@type": "VideoGame",
    "@id": `${SITE_URL}/g/${g.slug}#game`,
    name: g.title,
    url: `${SITE_URL}/g/${g.slug}`,
    description: g.blurb,
    ...(g.coverUrl ? { image: new URL(g.coverUrl, `${SITE_URL}/`).toString() } : {}),
    author: { "@type": "Person", name: g.authorCredit },
    publisher: { "@type": "Organization", name: g.developerName },
    // The developer's licence identifier as given (an SPDX id for the bundled games); uploads are not checked against SPDX.
    license: g.licenceSpdx,
    ...(g.sourceUrl ? { isBasedOn: g.sourceUrl } : {}),
    gamePlatform: "Web browser",
    applicationCategory: "Game",
    offers: {
      "@type": "Offer",
      url: `${SITE_URL}/play/${g.slug}`,
      price: ckbNumber(g.priceShannons),
      priceCurrency: "CKB",
      availability: "https://schema.org/InStock",
      description: `${dollars(g.priceShannons)} (${formatCkb(BigInt(g.priceShannons))}) to own. The first ${g.freeMinutes} minutes are free, then about ${centsPerMinute(g.rateShannons)} a minute of play, until the payments reach the price after about ${g.minutesToOwn} minutes; the player never pays more than the price. ${moneyNote()}`,
    },
  };
}

/** JSON for a <script type="application/ld+json">: "<" is escaped so a title or blurb can never close the tag. */
export function jsonLdText(data: Json): string {
  return JSON.stringify(data).replace(/</g, "\\u003c");
}
