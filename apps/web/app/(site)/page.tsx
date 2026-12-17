import { JsonLd } from "../../components/JsonLd";
import { HomePage } from "../../components/landing/HomePage";
import { siteJsonLd } from "../../lib/structured-data";

export default function Page() {
  return (
    <>
      <JsonLd data={siteJsonLd()} />
      <HomePage />
    </>
  );
}
