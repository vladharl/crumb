import { cloneElement, isValidElement, useId } from "react";
import type { ButtonHTMLAttributes, CSSProperties, HTMLAttributes, InputHTMLAttributes, ReactNode } from "react";

type CardProps = HTMLAttributes<HTMLDivElement> & { className?: string };
export const Card = ({ children, className = "", ...rest }: CardProps) => (
  <div className={`card ${className}`} {...rest}>{children}</div>
);

export const CardHead = ({ title, after }: { title: ReactNode; after?: ReactNode }) => (
  <div className="card-head">
    <h3>{title}</h3>
    <div style={{ flex: 1 }} />
    {after}
  </div>
);

type BtnProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: string;
  sm?: boolean;
  lg?: boolean;
  full?: boolean;
  icon?: ReactNode;
  iconOnly?: boolean;
};
export const Btn = ({ variant, sm, lg, full, icon, iconOnly, children, className, ...rest }: BtnProps) => {
  const cls = ["btn", variant, sm ? "sm" : "", lg ? "lg" : "", full ? "full" : "", iconOnly ? "icon-only" : "", className || ""]
    .filter(Boolean).join(" ");
  return (
    <button className={cls} {...rest}>
      {icon}{children}
    </button>
  );
};

type PillProps = HTMLAttributes<HTMLSpanElement> & {
  variant?: string;
  dot?: boolean;
  ring?: boolean;
  ringFill?: boolean;
  solid?: boolean;
};
export const Pill = ({ variant, children, dot, ring, ringFill, solid, className, ...rest }: PillProps) => {
  const cls = ["pill", variant, solid ? "solid" : "", className].filter(Boolean).join(" ");
  return (
    <span className={cls} {...rest}>
      {ring && <span className={`ring ${ringFill ? "fill" : ""}`} />}
      {dot && <span className="dot" />}
      {children}
    </span>
  );
};

type AvatarProps = HTMLAttributes<HTMLSpanElement> & { kind?: string; size?: string };
export const Avatar = ({ kind = "", size = "", children, className, ...rest }: AvatarProps) => (
  <span className={`avatar ${size} ${kind} ${className || ""}`} {...rest}>{children}</span>
);

type SwitchProps = Omit<InputHTMLAttributes<HTMLInputElement>, "onClick" | "onChange" | "role" | "type" | "checked"> & {
  on?: boolean;
  onClick?: () => void;
  /** The switch's name, when no visible label is tied to it. */
  label?: string;
};
// Marks the input as a native switch (Safari 17.4+): announced as on or off,
// and on iPhone (iOS 18+) a tap on it gives the system haptic. Set after
// mount, as React 18 has no `switch` prop.
const markSwitch = (el: HTMLInputElement | null) => { if (el && !el.hasAttribute("switch")) el.setAttribute("switch", ""); };
// A real checkbox with role=switch, so a tap is a native toggle. It is clear
// and lies over the drawn track (the span), and reaches past it to 30×26 for
// the hit area (WCAG 2.5.8) without changing the look.
export const Switch = ({ on, onClick, label, disabled, className, style, ...rest }: SwitchProps) => (
  <span
    className={["switch", on ? "on" : "", disabled ? "is-disabled" : "", className].filter(Boolean).join(" ")}
    style={{ position: "relative", ...(disabled ? { opacity: 0.55, cursor: "default" } : null), ...style }}
  >
    <input
      ref={markSwitch}
      type="checkbox"
      role="switch"
      className="switch-input"
      checked={!!on}
      aria-label={label}
      disabled={disabled}
      onChange={() => onClick?.()}
      {...rest}
    />
  </span>
);

const LABELABLE = new Set(["input", "select", "textarea"]);

export const Field = ({ label, help, htmlFor, children }: { label?: ReactNode; help?: ReactNode; htmlFor?: string; children?: ReactNode }) => {
  // Without htmlFor, the label is tied to a lone input, select or textarea
  // child (by its own id, else a generated one), so the label names it.
  const autoId = useId();
  let control = children;
  let forId = htmlFor;
  if (label && !forId && isValidElement<{ id?: string }>(children) && typeof children.type === "string" && LABELABLE.has(children.type)) {
    forId = children.props.id ?? autoId;
    if (!children.props.id) control = cloneElement(children, { id: autoId });
  }
  return (
    <div className="field">
      {label && <label className="field-label" htmlFor={forId}>{label}</label>}
      {control}
      {help && <span className="field-help">{help}</span>}
    </div>
  );
};

export const PageHead = ({ crumb, title, lede, actions, titleStyle }: {
  crumb?: ReactNode;
  title: ReactNode;
  lede?: ReactNode;
  actions?: ReactNode;
  // Lets a page tag its heading as a View Transition shared element — e.g. the
  // thread title that an inbox row morphs into. Inert everywhere else.
  titleStyle?: CSSProperties;
}) => (
  <div className="content-head">
    <div className="top-row">
      <div className="col gap-2 grow">
        {crumb && <span className="crumb">{crumb}</span>}
        <h1 style={titleStyle}>{title}</h1>
      </div>
      {actions && <div className="row gap-2" style={{ flexWrap: "wrap" }}>{actions}</div>}
    </div>
    {lede && <p className="lede">{lede}</p>}
  </div>
);

export const Phone = ({ children }: { children?: ReactNode }) => (
  <div className="phone-frame">{children}</div>
);
