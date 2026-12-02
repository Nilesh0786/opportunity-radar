import dotenv from "dotenv";
import path from "node:path";
import { TRUSTED_SOURCES } from "../config/sources";
import { fetchTinyFishBatch, TinyFishError } from "../lib/tinyfish";

dotenv.config({ path: path.resolve(process.cwd(), ".env.local") });
dotenv.config({ path: path.resolve(process.cwd(), ".env") });

async function main() {
  if (!process.env.TINYFISH_API_KEY) {
    console.error(
      "Missing TINYFISH_API_KEY. Add it to .env.local before running npm run test:sources."
    );
    process.exit(1);
  }

  console.log(
    `Testing ${TRUSTED_SOURCES.length} trusted sources with TinyFish Fetch...\n`
  );

  try {
    const urls = TRUSTED_SOURCES.map((s) => s.url);
    const { pages, failed } = await fetchTinyFishBatch(urls, {
      skipCache: true,
    });

    const rows = TRUSTED_SOURCES.map((src) => {
      const page = pages.get(src.url);
      if (failed.has(src.url) || !page) {
        return {
          name: src.name,
          status: "failed",
          chars: 0,
          preview: "",
        };
      }
      const chars = page.text.length;
      const status = chars >= 500 ? "ok" : "thin";
      const preview = page.text.replace(/\s+/g, " ").trim().slice(0, 120);
      return {
        name: src.name,
        status,
        chars,
        preview,
      };
    });

    console.table(rows);
  } catch (err) {
    if (err instanceof TinyFishError) {
      console.error(`TinyFish error: ${err.friendlyMessage}`);
    } else {
      console.error("Unexpected error:", err);
    }
    process.exit(1);
  }
}

main();
