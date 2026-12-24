import { splitName } from '../editor/edit-trail';

/** The name of an edited copy, "820-02652 (edited) v3", cut off before
 *  the number when there is no room: it is what tells two versions apart. */
export function VersionedName({ name, ...rest }: { name: string; title?: string; 'data-testid'?: string }) {
  const { title, version } = splitName(name);
  return <span className="vname" translate="no" {...rest}><span>{title}</span>{version !== undefined && <b> {`v${version}`}</b>}</span>;
}
