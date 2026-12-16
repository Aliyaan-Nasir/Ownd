import type { Metadata } from "next";
import { GamePricePage } from "../../../../../../components/dev/GamePrice";

export const metadata: Metadata = { title: "Price and length" };

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <GamePricePage gameId={decodeURIComponent(id)} />;
}
