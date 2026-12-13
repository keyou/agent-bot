import path from "node:path";
import type { Logger } from "pino";
import type { AppConfig } from "../../config/schema.js";
import { Companion } from "../../pet/Companion.js";
import type { PetContext } from "../../pet/World.js";
import { blueprintArtist } from "./BlueprintArtist.js";

export function workspacePet(config: AppConfig, logger: Logger) {
  const directory = path.join(path.dirname(config.storage.sqlitePath), "pet");
  let pet: Companion | undefined;
  return {
    request(body: unknown, context?: PetContext) {
      return (pet ??= new Companion(directory, Date.now, undefined, blueprintArtist(config, logger))).request(body, context);
    },
    chatStarted() {
      if (!pet) return;
      setImmediate(() => {
        try {
          pet?.chatStarted();
        } catch {
          logger.warn("Couldn't update the pet activity counter.");
        }
      });
    },
    close() {
      pet?.close();
      pet = undefined;
    },
  };
}
