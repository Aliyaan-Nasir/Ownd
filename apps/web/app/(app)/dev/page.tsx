import type { Metadata } from "next";
import { DevHome } from "../../../components/dev/DevHome";

export const metadata: Metadata = { title: "For developers" };

export default function Page() {
  return <DevHome />;
}
