import type { Metadata } from "next";
import { PlayScreen } from "../../../components/play/PlayScreen";

export const metadata: Metadata = { title: "Playing" };

export default async function Page({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  return <PlayScreen slug={slug} />;
}
