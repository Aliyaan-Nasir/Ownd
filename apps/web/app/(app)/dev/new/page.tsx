import type { Metadata } from "next";
import { NewGamePage } from "../../../../components/dev/NewGameForm";

export const metadata: Metadata = { title: "Upload a game" };

export default function Page() {
  return <NewGamePage />;
}
