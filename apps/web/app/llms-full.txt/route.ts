import { llmsFullTxt } from "../../lib/llms";
import { liveGames } from "../../lib/site";

export async function GET(): Promise<Response> {
  return new Response(llmsFullTxt(await liveGames()), { headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "public, max-age=300" } });
}
