import { Checkbox, Label } from '@styleguide'
import { RESIDENT_CONSENT_FINE_PRINT } from './consentCopy'
import ResidentConsentLabel from './ResidentConsentLabel'

// The consent checkbox and the fine print under it. The join form asks here;
// a resident who came in through Google is asked on the phone step instead,
// and the address step asks only if neither did.
export default function ResidentConsentBox({
  id,
  officialName,
  checked,
  onCheckedChange,
  error,
  testId = 'resident-consent',
}: {
  id: string
  officialName: string
  checked: boolean
  onCheckedChange: (checked: boolean) => void
  error?: string
  testId?: string
}): React.JSX.Element {
  return (
    <div className="flex flex-col gap-2">
      <div className="flex w-full items-start gap-3 rounded-lg border border-border p-4">
        <Checkbox
          id={id}
          checked={checked}
          onCheckedChange={(value) => onCheckedChange(value === true)}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${id}-error` : undefined}
          className="mt-0.5"
          data-testid={testId}
        />
        <Label htmlFor={id} variant="secondary">
          <ResidentConsentLabel officialName={officialName} />
        </Label>
      </div>
      {error && (
        <p id={`${id}-error`} className="text-sm text-destructive">
          {error}
        </p>
      )}
      <p className="text-xs text-muted-foreground">
        {RESIDENT_CONSENT_FINE_PRINT}
      </p>
    </div>
  )
}
