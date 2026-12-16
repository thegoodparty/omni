const FINDING_CATEGORY_LABELS: Record<string, string> = {
  residency: 'Residency',
  record: 'Record in office',
  statements: 'Public statements',
  funding: 'Campaign money',
  conflicts: 'Conflicts of interest',
  narrative: 'Campaign message',
}

export const plainLabel = (key: string): string => {
  const words = key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .trim()
    .toLowerCase()
  return words.charAt(0).toUpperCase() + words.slice(1)
}

export const findingCategoryLabel = (category: string): string =>
  FINDING_CATEGORY_LABELS[category] ?? plainLabel(category)
