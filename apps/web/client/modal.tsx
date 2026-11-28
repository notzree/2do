import { useEffect, useRef, type ReactNode } from "react";
import { UNSAFE_PortalProvider } from "react-aria/PortalProvider";

export function Modal({
	title,
	close,
	children,
	alert = false,
}: {
	title: string;
	close: () => void;
	children: ReactNode;
	alert?: boolean;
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
					Close
				</button>
			</div>
			<UNSAFE_PortalProvider getContainer={() => overlays.current}>{children}</UNSAFE_PortalProvider>
			<div className="modal-overlays" ref={overlays} />
		</dialog>
	);
}
