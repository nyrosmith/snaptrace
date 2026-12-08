/**
 * Minimal FreeCAD document writer (Document.xml in a zip). Only the properties that differ
 * from FreeCAD's defaults are written; FreeCAD fills in the rest when it opens the file.
 * Features without a stored shape are marked as touched, so one recompute (Ctrl+R) builds
 * them. Checked with FreeCAD 1.0 and 26.3.
 */
import { makeZip } from './zip.ts';
import type { Pt } from '../types.ts';

export const xesc = (t: string) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const num = (v: number) => (Math.round(v * 1e9) / 1e9).toString();

export const P = {
  str: (name: string, v: string) => `<Property name="${name}" type="App::PropertyString"><String value="${xesc(v)}"/></Property>`,
  link: (name: string, v: string) => `<Property name="${name}" type="App::PropertyLink"><Link value="${v}"/></Property>`,
  links: (name: string, v: string[]) => `<Property name="${name}" type="App::PropertyLinkList"><LinkList count="${v.length}">${v.map(x => `<Link value="${x}"/>`).join('')}</LinkList></Property>`,
  linkSub: (name: string, obj: string, subs: string[] = []) => `<Property name="${name}" type="App::PropertyLinkSub"><LinkSub value="${obj}" count="${subs.length}">${subs.map(s => `<Sub value="${s}"/>`).join('')}</LinkSub></Property>`,
  bool: (name: string, v: boolean) => `<Property name="${name}" type="App::PropertyBool"><Bool value="${v}"/></Property>`,
  float: (name: string, v: number, type = 'App::PropertyLength') => `<Property name="${name}" type="${type}"><Float value="${num(v)}"/></Property>`,
  enumv: (name: string, v: number) => `<Property name="${name}" type="App::PropertyEnumeration"><Integer value="${v}"/></Property>`,
  // FreeCAD restores the rotation from angle and axis (A, O), so both forms must agree
  placement: (name: string, pos: [number, number, number], q: [number, number, number, number] = [0, 0, 0, 1]) => {
    const a = 2 * Math.acos(Math.max(-1, Math.min(1, q[3]))), s = Math.sin(a / 2);
    const ax = s > 1e-12 ? [q[0] / s, q[1] / s, q[2] / s] : [0, 0, 1];
    return `<Property name="${name}" type="App::PropertyPlacement"><PropertyPlacement Px="${num(pos[0])}" Py="${num(pos[1])}" Pz="${num(pos[2])}" Q0="${num(q[0])}" Q1="${num(q[1])}" Q2="${num(q[2])}" Q3="${num(q[3])}" A="${num(a)}" Ox="${num(ax[0])}" Oy="${num(ax[1])}" Oz="${num(ax[2])}"/></Property>`;
  },
};

/** Rotation about z as a quaternion. */
export const qz = (a: number): [number, number, number, number] => [0, 0, Math.sin(a / 2), Math.cos(a / 2)];

// placements FreeCAD uses for the origin features
const ORIGIN: [string, string, [number, number, number, number]][] = [
  ['X_Axis', 'App::Line', [0, 0, 0, 1]], ['Y_Axis', 'App::Line', [0.5, 0.5, 0.5, 0.5]], ['Z_Axis', 'App::Line', [0.5, -0.5, 0.5, 0.5]],
  ['XY_Plane', 'App::Plane', [0, 0, 0, 1]], ['XZ_Plane', 'App::Plane', [Math.SQRT1_2, 0, 0, Math.SQRT1_2]], ['YZ_Plane', 'App::Plane', [0.5, 0.5, 0.5, 0.5]],
];

export type Plane = 'XY_Plane' | 'XZ_Plane' | 'YZ_Plane';

export class FcDoc {
  private objects: string[] = [];
  private data: string[] = [];
  private files: { name: string; data: string | Uint8Array<ArrayBuffer> }[] = [];
  private names = new Set<string>();
  private readonly title: string;
  constructor(title: string) { this.title = title; }

  /** A free object name based on `base` (FreeCAD style: Base, Base001, …). */
  name(base: string): string {
    let n = base, i = 0;
    while (this.names.has(n)) n = `${base}${String(++i).padStart(3, '0')}`;
    this.names.add(n);
    return n;
  }

  add(type: string, name: string, props: string[], o: { ext?: string; touched?: boolean } = {}) {
    this.objects.push(`<Object type="${type}" name="${name}" id="${this.objects.length + 1}"${o.touched ? ' Touched="1"' : ''}/>`);
    const ext = o.ext ? ` Extensions="True"><Extensions Count="1"><Extension type="${o.ext}" name="${o.ext.split('::')[1]}"></Extension></Extensions` : '';
    this.data.push(`<Object name="${name}"${ext}><Properties Count="${props.length}" TransientCount="0">${props.join('')}</Properties></Object>`);
  }

  file(name: string, data: string | Uint8Array<ArrayBuffer>) { this.files.push({ name, data }); }

  /** Origin with axes and planes; returns the names of the origin and its planes. */
  origin(): { origin: string; planes: Record<Plane, string>; axes: Record<'X_Axis' | 'Y_Axis' | 'Z_Axis', string> } {
    const feats = ORIGIN.map(([role, type, q]) => {
      const n = this.name(role);
      this.add(type, n, [P.str('Role', role), P.placement('Placement', [0, 0, 0], q)]);
      return [role, n] as const;
    });
    const origin = this.name('Origin');
    this.add('App::Origin', origin, [P.links('OriginFeatures', feats.map(f => f[1]))], { ext: 'App::GeoFeatureGroupExtension' });
    const map = Object.fromEntries(feats);
    return { origin, planes: { XY_Plane: map.XY_Plane, XZ_Plane: map.XZ_Plane, YZ_Plane: map.YZ_Plane }, axes: { X_Axis: map.X_Axis, Y_Axis: map.Y_Axis, Z_Axis: map.Z_Axis } };
  }

  sketch(name: string, label: string, geometry: string[], constraints: string[], attach?: { plane: string; offset?: [number, number, number] }) {
    const props = [
      P.str('Label', label),
      `<Property name="Geometry" type="Part::PropertyGeometryList"><GeometryList count="${geometry.length}">\n${geometry.join('\n')}\n</GeometryList></Property>`,
      `<Property name="Constraints" type="Sketcher::PropertyConstraintList"><ConstraintList count="${constraints.length}">\n${constraints.join('\n')}\n</ConstraintList></Property>`,
    ];
    if (attach) {
      props.push(`<Property name="AttachmentSupport" type="App::PropertyLinkSubList"><LinkSubList count="1"><Link obj="${attach.plane}" sub=""/></LinkSubList></Property>`);
      props.push(P.enumv('MapMode', 5)); // FlatFace
      if (attach.offset) props.push(P.placement('AttachmentOffset', attach.offset));
    } else props.push(P.placement('Placement', [0, 0, 0]));
    // attached sketches get their placement from the support on recompute
    this.add('Sketcher::SketchObject', name, props, { ext: 'Part::AttachExtension', touched: !!attach });
  }

  body(name: string, label: string, origin: string, group: string[], tip: string) {
    this.add('PartDesign::Body', name, [P.str('Label', label), P.links('Group', group), P.link('Origin', origin), P.link('Tip', tip)], { ext: 'App::OriginGroupExtension' });
  }

  /** Pad (type 0 length) or pocket (type 0 length, 1 through all). */
  feature(kind: 'Pad' | 'Pocket', name: string, label: string, profile: string, o: { length?: number; type?: number; midplane?: boolean; reversed?: boolean; base?: string }) {
    const props = [P.str('Label', label), P.linkSub('Profile', profile)];
    if (o.base) props.push(P.link('BaseFeature', o.base));
    if (o.length !== undefined) props.push(P.float('Length', o.length));
    if (o.type) props.push(P.enumv('Type', o.type));
    if (o.midplane) props.push(P.bool('Midplane', true));
    if (o.reversed) props.push(P.bool('Reversed', true));
    props.push(P.bool('Refine', true));
    this.add(`PartDesign::${kind}`, name, props, { ext: 'App::SuppressibleExtension', touched: true });
  }

  revolution(name: string, label: string, profile: string) {
    this.add('PartDesign::Revolution', name, [P.str('Label', label), P.linkSub('Profile', profile), P.linkSub('ReferenceAxis', profile, ['H_Axis']),
      P.float('Angle', 360, 'App::PropertyAngle'), P.bool('Refine', true)], { ext: 'App::SuppressibleExtension', touched: true });
  }

  imagePlane(name: string, label: string, file: string, centre: Pt, z: number, angle: number, w: number, h: number) {
    this.add('Image::ImagePlane', name, [P.str('Label', label), `<Property name="ImageFile" type="App::PropertyFileIncluded"><FileIncluded file="${file}"/></Property>`,
      P.placement('Placement', [centre[0], centre[1], z], qz(angle)), P.float('XSize', w), P.float('YSize', h)]);
  }

  toBlob(): Blob {
    const xml = `<?xml version='1.0' encoding='utf-8'?>
<!-- FreeCAD Document, created by snaptrace -->
<Document SchemaVersion="4" ProgramVersion="1.0.0 (snaptrace)" FileVersion="1">
<Properties Count="1"><Property name="Label" type="App::PropertyString"><String value="${xesc(this.title)}"/></Property></Properties>
<Objects Count="${this.objects.length}">
${this.objects.join('\n')}
</Objects>
<ObjectData Count="${this.data.length}">
${this.data.join('\n')}
</ObjectData>
</Document>
`;
    return makeZip([{ name: 'Document.xml', data: xml }, ...this.files]);
  }
}
