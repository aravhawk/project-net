/** Push limits shared by the server and the settings UI. No zod here, so client components may import it. */

/** Devices one member can receive push notifications on. Turning it on for one more replaces the least recently used. */
export const MAX_PUSH_DEVICES = 10;
