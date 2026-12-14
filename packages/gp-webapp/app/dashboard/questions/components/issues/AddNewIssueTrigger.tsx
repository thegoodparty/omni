import { Button } from '@styleguide'
import { PlusIcon } from '@styleguide/components/ui/icons'

interface AddNewIssueTriggerProps {
  onClick: () => void
}

export const AddNewIssueTrigger = ({
  onClick,
}: AddNewIssueTriggerProps): React.JSX.Element => (
  <Button
    variant="outline"
    size="large"
    className="mt-2 w-full"
    icon={<PlusIcon />}
    onClick={onClick}
  >
    Add a new issue…
  </Button>
)
