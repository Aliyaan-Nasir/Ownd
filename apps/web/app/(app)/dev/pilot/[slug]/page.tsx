import type { Metadata } from "next";
import { PilotDashboardPage } from "../../../../../components/dev/Dashboard";
import { liveGames } from "../../../../../lib/site";

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  const game = (await liveGames()).find((g) => g.slug === decodeURIComponent(slug));
  return { title: game ? `${game.title} dashboard` : "Pilot dashboard" };
}

export default async function Page({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  return <PilotDashboardPage slug={decodeURIComponent(slug)} />;
}
