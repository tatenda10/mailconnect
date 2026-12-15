import dotenv from "dotenv";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createApp } from "./server.js";
import { getConfig } from "./config.js";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../../");
dotenv.config({ path: resolve(projectRoot, ".env") });

const config = getConfig();
createApp(config).listen(config.PORT, "127.0.0.1", () => {
  console.log(`Upick API listening on 127.0.0.1:${config.PORT}`);
});
