import type { Metadata } from "next";
import { LicencesPage } from "../../../components/licences/LicencesPage";

export const metadata: Metadata = { title: "Licences" };

export default function Page() {
  return <LicencesPage />;
}
