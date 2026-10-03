import marketplace from "../../../src/data/mcpMarketplace.json";

interface Entry {
  id: string;
  name: string;
}

/** Reads the app's own marketplace file so the site never drifts from what ships. Drops the "-mcp" duplicate listings. */
export const MCP_SERVER_NAMES: string[] = (marketplace as Entry[])
  .filter((entry) => !entry.id.endsWith("-mcp"))
  .map((entry) => entry.name);
