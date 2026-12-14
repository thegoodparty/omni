export const TEXT_OPT_OUT_LIST_HREF = '/dashboard/account/opt-out-list'

export const TEXT_OPT_OUT_LIST_COPY = {
  title: 'Texting opt-out list',
  caption: "People here won't receive your text messages.",
  back: 'Back',
  backToText: 'Back to your text',
  backToAccount: 'Back to account settings',
  searchLabel: 'Add someone to your list',
  listLabel: 'On your opt-out list',
  alreadyListed: 'On your opt-out list',
  noPhone: 'No mobile number',
  unnamed: 'Name not on file',
  emptyTitle: 'No one on your list yet',
  emptyMessage: 'Search for a voter by name or phone to add them.',
  loadFailed: "Couldn't load your opt-out list",
  addFailed: (name: string) => `Couldn't add ${name}`,
  tryAgain: 'Try again',
  confirmTitle: (name: string) => `Add ${name} to your opt-out list?`,
  confirmBody: (name: string) =>
    `${name} won't get your texts again, and you can't take them off the list.`,
  cancel: 'Cancel',
  confirmAction: 'Add to list',
  card: {
    title: 'Texting opt-out list',
    action: 'View list',
  },
} as const
