import type { Metadata } from "next";
import { GamePage } from "../../../../components/game/GamePage";
import { JsonLd } from "../../../../components/JsonLd";
import { liveGames } from "../../../../lib/site";
import { gameJsonLd } from "../../../../lib/structured-data";

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  const game = (await liveGames()).find((g) => g.slug === slug);
  if (!game) return {};
  const description = `${game.blurb} Play the first 10 minutes free, then own it as you play.`;
  return { title: game.title, description, openGraph: { title: `${game.title} - Ownd`, description } };
}

export default async function Page({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const game = (await liveGames()).find((g) => g.slug === slug);
  return (
    <>
      {game && <JsonLd data={gameJsonLd(game)} />}
      <GamePage slug={slug} />
    </>
  );
}
