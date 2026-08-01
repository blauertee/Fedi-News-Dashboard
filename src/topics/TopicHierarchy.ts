import { CooccurrenceStore } from "./CooccurrenceStore.js";
import type { TopicStore } from "./TopicStore.js";
import type { TopicId, TopicNode, TopicTree } from "../domain/taxonomy.js";
import type { TopicKnobs } from "../config/settings.js";
import { SEED_TOPIC_ROOTS } from "../domain/taxonomy.js";
import { topicLabel } from "./TagNormalizer.js";
import { getConfig } from "../config/Config.js";
import { createLogger } from "../util/log.js";

const log = createLogger("topics");

/**
 * Derives the topic tree from co-occurrence statistics by **subsumption**
 * (Sanderson & Croft): a general tag that a niche tag almost always appears
 * alongside is treated as the niche tag's parent.
 *
 * For candidate parent A and child C, using counts from the `CooccurrenceStore`:
 *
 *   P(A | C) = co(A, C) / df(C)
 *
 * A subsumes C (A becomes a parent of C) when:
 *   - P(A | C) >= SUBSUMPTION_MIN          (C's items nearly always carry A),
 *   - df(A) > df(C)                         (the parent is strictly more common),
 *   - P(A | C) > P(C | A)                   (the relation is asymmetric).
 *
 * That yields a DAG. A transitive reduction (drop A->C when A->B->C exists) plus
 * keeping each child's most specific surviving parent collapses it to a tree.
 * `SEED_TOPIC_ROOTS` are inserted as pre-existing top-level nodes; any tag whose
 * df clears `ROOT_EMERGENCE_DF` but that nothing subsumes becomes its own
 * emergent root — so the tree is anchored but open. Only tags past `MIN_TAG_DF`
 * enter at all.
 *
 * Recompute is batch/periodic (e.g. after a backfill window), not per-item,
 * because the stream is progressive. The derived tree is portable user context,
 * so it persists (via `TopicStore`) to the PROFILE tier, preserving each node's
 * learned `interest`.
 */
export class TopicHierarchy {
  constructor(
    private readonly topics: TopicStore,
    private readonly cooccurrence: CooccurrenceStore,
    private readonly knobs: TopicKnobs,
  ) {}

  /** Rebuild the tree from current co-occurrence counts and persist it. */
  async recompute(): Promise<TopicTree> {
    const { df, co } = await this.cooccurrence.snapshot();
    const existing = await this.topics.getTree();

    // Vocabulary: tags whose document frequency clears the noise floor.
    const vocab = Object.keys(df).filter((t) => (df[t] ?? 0) >= this.knobs.MIN_TAG_DF);

    // Candidate subsumption edges A -> C (A is a parent of C).
    const candidateParents = new Map<TopicId, Set<TopicId>>();
    for (const c of vocab) {
      const dfC = df[c]!;
      for (const a of vocab) {
        if (a === c) continue;
        const dfA = df[a]!;
        if (dfA <= dfC) continue; // parent must be strictly more common
        const coAC = co[CooccurrenceStore.pairKeyFor(a, c)] ?? 0;
        if (coAC === 0) continue;
        const pAC = coAC / dfC;
        const pCA = coAC / dfA;
        if (pAC >= this.knobs.SUBSUMPTION_MIN && pAC > pCA) {
          (candidateParents.get(c) ?? setIn(candidateParents, c)).add(a);
        }
      }
    }

    // Transitive reduction + most-specific parent: keep one parent per child.
    const parentOf = new Map<TopicId, TopicId>();
    for (const [child, parents] of candidateParents) {
      const reduced = reduceParents(parents, candidateParents);
      // Most specific = smallest df among survivors (still > df(child)).
      const best = [...reduced].sort((a, b) => (df[a] ?? 0) - (df[b] ?? 0))[0];
      if (best) parentOf.set(child, best);
    }

    // Assemble the tree, preserving learned interest and emitting seed roots.
    const neutral = getConfig().ui.interests.neutral;
    const tree: TopicTree = {};
    const ensure = (id: TopicId): TopicNode => {
      const node =
        tree[id] ??
        (tree[id] = {
          id,
          label: existing[id]?.label ?? topicLabel(id),
          parents: [],
          children: [],
          df: df[id] ?? 0,
          // Preserve the user's learned affinity + lock across recomputes.
          interest: existing[id]?.interest ?? neutral,
          locked: existing[id]?.locked ?? false,
        });
      return node;
    };

    for (const root of SEED_TOPIC_ROOTS) ensure(root);
    for (const t of vocab) ensure(t).df = df[t] ?? 0;

    for (const [child, parent] of parentOf) {
      const childNode = ensure(child);
      const parentNode = ensure(parent);
      childNode.parents = [parent];
      if (!parentNode.children.includes(child)) parentNode.children.push(child);
    }

    // Carry over the user's non-neutral or locked topics even when they fall
    // below the vocabulary floor. The tree is rebuilt from `vocab` alone, so
    // without this an explicit *Hide* on a rare topic (or any learned affinity
    // on one) would silently revert to neutral on the next recompute. They are
    // kept as position-less leaves — data, not structure.
    for (const [id, node] of Object.entries(existing)) {
      if (tree[id]) continue;
      if (node.locked || node.interest !== neutral) {
        tree[id] = { ...node, parents: [], children: [], df: df[id] ?? node.df };
      }
    }

    await this.topics.setTree(tree);
    log.info("hierarchy recomputed", {
      vocab: vocab.length,
      edges: parentOf.size,
      nodes: Object.keys(tree).length,
    });
    return tree;
  }

  /** Load the last derived tree from PROFILE. */
  async current(): Promise<TopicTree> {
    return this.topics.getTree();
  }

  /** The ancestor chain (most specific first) up to a root. */
  ancestorsOf(tree: TopicTree, id: TopicId): TopicNode[] {
    const chain: TopicNode[] = [];
    const seen = new Set<TopicId>([id]);
    let parent = tree[id]?.parents[0];
    while (parent && !seen.has(parent) && tree[parent]) {
      seen.add(parent);
      chain.push(tree[parent]!);
      parent = tree[parent]!.parents[0];
    }
    return chain;
  }
}

/** Drop any candidate parent that is itself an ancestor of another parent. */
function reduceParents(
  parents: Set<TopicId>,
  candidateParents: Map<TopicId, Set<TopicId>>,
): Set<TopicId> {
  const survivors = new Set(parents);
  for (const a of parents) {
    for (const b of parents) {
      if (a === b) continue;
      // A -> ... -> B means A is the more general grandparent; B subsumes it.
      if (hasPath(a, b, candidateParents)) {
        survivors.delete(a);
        break;
      }
    }
  }
  return survivors.size > 0 ? survivors : parents;
}

/** Is `to` reachable from `from` following child->parent candidate edges? */
function hasPath(
  from: TopicId,
  to: TopicId,
  candidateParents: Map<TopicId, Set<TopicId>>,
): boolean {
  // `candidateParents.get(x)` are x's parents; we ask whether `from` is an
  // ancestor of `to`, i.e. walking up from `to` reaches `from`.
  const stack = [to];
  const seen = new Set<TopicId>();
  while (stack.length) {
    const node = stack.pop()!;
    for (const p of candidateParents.get(node) ?? []) {
      if (p === from) return true;
      if (!seen.has(p)) {
        seen.add(p);
        stack.push(p);
      }
    }
  }
  return false;
}

function setIn(map: Map<TopicId, Set<TopicId>>, key: TopicId): Set<TopicId> {
  const s = new Set<TopicId>();
  map.set(key, s);
  return s;
}
