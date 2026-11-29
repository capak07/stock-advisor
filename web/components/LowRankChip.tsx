import { type AvoidCheck, avoidLabel, avoidWhy, LOW_RANK_LABEL, lowRankWhy, type RankFlag } from '@/lib/low-rank'

/**
 * The model rank badge: "Model rank: bottom N%" in the avoid colour for a stock flagged avoid, else Low model
 * rank. Its explanation is the tooltip and the accessible description.
 */
export function LowRankChip({ flag, check = null }: { flag: RankFlag; check?: AvoidCheck | null }) {
  const [className, label, why] = flag.avoid
    ? ['chip rank-avoid', avoidLabel(flag.pct), avoidWhy(flag, check)]
    : ['chip low-rank', LOW_RANK_LABEL, lowRankWhy(flag.scored)]
  return (
    <span className={className} title={why} aria-label={`${label}. ${why}`}>
      {label}
    </span>
  )
}
