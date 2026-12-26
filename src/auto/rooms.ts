import type { Rooms } from './types.js';

/** The room of one frame in a table of rooms (`Network.room`): only its own entry. A group can have the ID of a key
 * that every object inherits, such as `constructor` or `toString`. A plain read then gives a function for a frame
 * that has no room, and its sides give no number. Every reader of the table reads through this function. */
export const roomOfFrame = (rooms: Rooms | undefined, id: string): Rooms[string] | undefined =>
  rooms && Object.hasOwn(rooms, id) ? rooms[id] : undefined;
