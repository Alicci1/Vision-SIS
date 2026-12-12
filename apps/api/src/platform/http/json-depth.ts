import type { IncomingMessage, ServerResponse } from 'node:http';
import { BadRequestException } from '@nestjs/common';

/**
 * The most levels of objects and arrays a JSON body may nest. No request needs more than a few. Validation walks a body
 * recursively, so a body nested thousands of levels deep would overflow the call stack.
 */
export const MAX_JSON_DEPTH = 32;

/**
 * True when the value nests objects and arrays more than maxDepth levels deep; a value that is neither is no level.
 * Measured with a stack of its own, not by recursion, so any depth is measured without overflowing the call stack.
 */
export function nestedDeeperThan(value: unknown, maxDepth: number): boolean {
  const pending: { readonly item: unknown; readonly depth: number }[] = [{ item: value, depth: 1 }];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const { item, depth } = next;
    if (typeof item !== 'object' || item === null) {
      continue;
    }
    if (depth > maxDepth) {
      return true;
    }
    for (const child of Object.values(item)) {
      pending.push({ item: child, depth: depth + 1 });
    }
  }
  return false;
}

/** A request as the JSON body parser leaves it: with the parsed body, when there was one. */
interface ParsedRequest extends IncomingMessage {
  readonly body?: unknown;
}

/**
 * Middleware after the JSON body parser: refuses a body nested more than MAX_JSON_DEPTH levels deep with the answer a
 * malformed body gets (400 bad_request), before anything walks it.
 */
export function limitJsonDepth(
  req: ParsedRequest,
  _res: ServerResponse,
  next: (error?: unknown) => void,
): void {
  if (nestedDeeperThan(req.body, MAX_JSON_DEPTH)) {
    next(new BadRequestException());
    return;
  }
  next();
}
