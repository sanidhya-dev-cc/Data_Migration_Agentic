// Load backend/.env regardless of the directory the server is started from.
// Imported first so variables are set before other modules read them.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

export const BACKEND_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
dotenv.config({ path: path.join(BACKEND_ROOT, '.env') });
