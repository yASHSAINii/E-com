import { useRegions, useSaveAddress } from '../api/hooks.js';
import { Field, Form } from './ui.jsx';

// Add countries here once you have shipping and tax rates for them
const COUNTRIES = { IN: 'India' };

export function AddressForm({ address = {}, onDone }) {
  const save = useSaveAddress();
  const country = address.country_code ?? 'IN';
  const regions = useRegions(country);
  if (regions.isPending) return <p>Loading…</p>;
  return (
    <Form action={save} submit="Save address" onSubmit={(b) => save.mutate({ ...b, id: address.id }, { onSuccess: onDone })}>
      <Field label="Full name" name="recipient_name" required maxLength={100} autoComplete="name" defaultValue={address.recipient_name} />
      <Field label="Mobile number" name="ph_no" type="tel" required autoComplete="tel" defaultValue={address.ph_no ?? ''} />
      <Field label="Address" name="line1" required maxLength={255} autoComplete="address-line1" defaultValue={address.line1} />
      <Field label="Address line 2 (optional)" name="line2" maxLength={255} autoComplete="address-line2" defaultValue={address.line2 ?? ''} />
      <Field label="City" name="city" required maxLength={100} autoComplete="address-level2" defaultValue={address.city} />
      {/* From the server's list: the tax depends on the exact spelling */}
      <Field label="State" as="select" name="state" required defaultValue={address.state ?? ''}>
        <option value="">Choose…</option>
        {regions.data?.map((r) => <option key={r}>{r}</option>)}
      </Field>
      <Field label="PIN code" name="postal_code" required inputMode="numeric" autoComplete="postal-code" defaultValue={address.postal_code ?? ''} />
      <Field label="Country" as="select" name="country_code" defaultValue={country}>
        {Object.entries(COUNTRIES).map(([code, name]) => <option key={code} value={code}>{name}</option>)}
      </Field>
      <label className="check"><input type="checkbox" name="is_default_shipping" defaultChecked={address.is_default_shipping} /> Use by default</label>
    </Form>
  );
}
export const AddressText = ({ a }) => [a.recipient_name, a.line1, a.line2, a.city, a.state, a.postal_code, a.ph_no].filter(Boolean).join(', ');
