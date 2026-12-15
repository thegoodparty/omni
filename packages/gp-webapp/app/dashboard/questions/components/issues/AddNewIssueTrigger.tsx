import { Button } from '@styleguide'
import { PlusIcon } from '@styleguide/components/ui/icons'

interface AddNewIssueTriggerProps {
  onClick: () => void
}

export const AddNewIssueTrigger = ({
  onClick,
}: AddNewIssueTriggerProps): React.JSX.Element => (
  <Button
    variant="ghostPrimary"
    className="mt-2 w-full lg:mx-auto lg:flex lg:w-fit"
    icon={<PlusIcon />}
    onClick={onClick}
  >
    Add a new issue…
  </Button>
)
