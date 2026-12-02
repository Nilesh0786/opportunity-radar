# Opportunity Radar

**Opportunity Radar** is a Next.js web application that helps Indian college students discover **currently open** internships, hackathons, competitions, scholarships, fellowships, and open-source programs matched to their profile using live web data.

It combines **TinyFish Search & Fetch** (to search and extract live pages from 20 trusted Indian and global student platforms) with **Google Gemini** (`@google/genai`) to understand your goals, triage promising links, extract structured opportunity details, filter out expired listings, and rank results by fit.

---

## Setup (4 Steps)

1. **Install dependencies**

   ```bash
   npm install
   ```

2. **Add API keys to `.env.local`**

   Copy `.env.example` to `.env.local` and fill in your keys:

   ```bash
   cp .env.example .env.local
   ```

   ```env
   TINYFISH_API_KEY=your_tinyfish_api_key_here
   OPENROUTER_API_KEY=your_openrouter_api_key_here
   OPENROUTER_MODEL=openrouter/free
   ```

3. **Test the 20 trusted sources**

   ```bash
   npm run test:sources
   ```

   This fetches all 20 listing URLs with TinyFish Fetch and prints a table showing each source's status (`ok`, `thin`, or `failed`), character count, and a 120-character text preview.

4. **Start the development server**

   ```bash
   npm run dev
   ```

   Open [http://localhost:3000](http://localhost:3000) in your browser.

---

## Adding or Removing Sources

All trusted sources live in [`config/sources.ts`](config/sources.ts). Each entry has:

```ts
{
  name: "Devfolio",
  url: "https://devfolio.co/hackathons",
  domain: "devfolio.co",
  category: "Hackathons", // Internships | Hackathons | Competitions | Scholarships | Fellowships | Open Source
  jsHeavy: false,
}
```

Add, edit, or remove entries in `TRUSTED_SOURCES`—both the `/api/radar` pipeline and `npm run test:sources` read directly from this array.

> **Note on `jsHeavy` sources:** Some platforms (marked `jsHeavy: true` in `config/sources.ts`, such as Hack2skill, DoraHacks, Unstop, Kaggle, and Buddy4Study) render most of their listings client-side with JavaScript and may return thin text with TinyFish Fetch. These are prime candidates for upgrading to the **TinyFish Agent API** (`https://agent.tinyfish.ai/v1/automation/run-sse`) in a future version.
