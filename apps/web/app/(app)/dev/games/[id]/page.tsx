import type { Metadata } from "next";
import { DashboardPage } from "../../../../../components/dev/Dashboard";

export const metadata: Metadata = { title: "Dashboard" };

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <DashboardPage gameId={decodeURIComponent(id)} />;
}
