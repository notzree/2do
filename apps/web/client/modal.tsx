import { X } from "lucide-react";
import { useEffect, useRef, type ReactNode } from "react";
import { UNSAFE_PortalProvider } from "react-aria/PortalProvider";

export function Modal({
	title,
	close,
	children,
	alert = false,
  className,
}: {
	title: string;
	close: () => void;
	children: ReactNode;
	alert?: boolean;
  className?: string;
}) {
	const ref = useRef<HTMLDialogElement>(null);
	const overlays = useRef<HTMLDivElement>(null);
	useEffect(() => {
		const dialog = ref.current!;
		dialog.showModal();
		return () => dialog.close();
	}, []);
	return (
		<dialog
			ref={ref}
      className={className}
			aria-label={title}
			role={alert ? "alertdialog" : undefined}
			onCancel={(event) => {
				event.preventDefault();
				close();
			}}
		>
			<div className="section-head">
				<h2>{title}</h2>
				<button className="plain" onClick={close} aria-label="Close dialog">
					{className ? <X size={18} aria-hidden="true" /> : "Close"}
				</button>
			</div>
			<UNSAFE_PortalProvider getContainer={() => overlays.current}>{children}</UNSAFE_PortalProvider>
			<div className="modal-overlays" ref={overlays} />
		</dialog>
	);
}
