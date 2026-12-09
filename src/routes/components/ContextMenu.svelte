<script lang="ts" module>
	export interface MenuItem {
		label?: string;
		danger?: boolean;
		separator?: boolean;
		disabled?: boolean;
		checked?: boolean;
		indent?: number;
		submenu?: MenuItem[];
		action?: () => void;
	}
</script>

<script lang="ts">
	let {
		x,
		y,
		items,
		onclose
	}: {
		x: number;
		y: number;
		items: MenuItem[];
		onclose: () => void;
	} = $props();

	let menuEl: HTMLDivElement | null = $state(null);
	// svelte-ignore state_referenced_locally
	let posX = $state(x);
	// svelte-ignore state_referenced_locally
	let posY = $state(y);
	let focusedIdx = $state(-1);
	let openSubIdx = $state<number | null>(null);
	let subFlipLeft = $state(false);

	$effect(() => {
		if (!menuEl) return;
		const rect = menuEl.getBoundingClientRect();
		const pad = 8;
		let nx = x;
		let ny = y;
		if (nx + rect.width > window.innerWidth - pad) {
			nx = Math.max(pad, window.innerWidth - rect.width - pad);
		}
		if (ny + rect.height > window.innerHeight - pad) {
			ny = Math.max(pad, window.innerHeight - rect.height - pad);
		}
		posX = nx;
		posY = ny;
		subFlipLeft = nx + rect.width + 200 > window.innerWidth - pad;
	});

	$effect(() => {
		const onPointerDown = (e: PointerEvent) => {
			if (menuEl && !menuEl.contains(e.target as Node)) onclose();
		};
		const onKeyDown = (e: KeyboardEvent) => {
			if (e.key === 'Escape') {
				e.preventDefault();
				onclose();
				return;
			}
			const actionable = items
				.map((it, i) => ({ it, i }))
				.filter(({ it }) => !it.separator && !it.disabled);
			if (!actionable.length) return;
			if (e.key === 'ArrowDown') {
				e.preventDefault();
				const curPos = actionable.findIndex((a) => a.i === focusedIdx);
				const next = actionable[(curPos + 1) % actionable.length];
				focusedIdx = next.i;
			} else if (e.key === 'ArrowUp') {
				e.preventDefault();
				const curPos = actionable.findIndex((a) => a.i === focusedIdx);
				const prev = actionable[(curPos <= 0 ? actionable.length : curPos) - 1];
				focusedIdx = prev.i;
			} else if (e.key === 'ArrowRight' && focusedIdx >= 0 && items[focusedIdx]?.submenu?.length) {
				e.preventDefault();
				openSubIdx = focusedIdx;
			} else if (e.key === 'ArrowLeft' && openSubIdx !== null) {
				e.preventDefault();
				openSubIdx = null;
			} else if (e.key === 'Enter' && focusedIdx >= 0) {
				e.preventDefault();
				const item = items[focusedIdx];
				if (item?.submenu?.length) {
					openSubIdx = openSubIdx === focusedIdx ? null : focusedIdx;
				} else if (item?.action && !item.disabled) {
					item.action();
					onclose();
				}
			}
		};
		const onBlur = () => onclose();
		const onScroll = (e: Event) => {
			if (menuEl && menuEl.contains(e.target as Node)) return;
			onclose();
		};
		document.addEventListener('pointerdown', onPointerDown, true);
		document.addEventListener('keydown', onKeyDown);
		window.addEventListener('blur', onBlur);
		window.addEventListener('scroll', onScroll, true);
		return () => {
			document.removeEventListener('pointerdown', onPointerDown, true);
			document.removeEventListener('keydown', onKeyDown);
			window.removeEventListener('blur', onBlur);
			window.removeEventListener('scroll', onScroll, true);
		};
	});
</script>

<div
	class="ctx-menu"
	role="menu"
	bind:this={menuEl}
	style:left="{posX}px"
	style:top="{posY}px"
>
	{#each items as item, i (i)}
		{#if item.separator}
			<div class="ctx-sep" role="separator"></div>
		{:else if item.submenu}
			<!-- svelte-ignore a11y_no_static_element_interactions -->
			<div
				class="ctx-sub-wrap"
				onmouseenter={() => (openSubIdx = i)}
				onmouseleave={() => { if (openSubIdx === i) openSubIdx = null; }}
			>
				<button
					class="ctx-item"
					class:focused={focusedIdx === i}
					role="menuitem"
					aria-haspopup="menu"
					aria-expanded={openSubIdx === i}
					disabled={item.disabled}
					onclick={() => (openSubIdx = openSubIdx === i ? null : i)}
				>
					<span class="ctx-label">{item.label}</span>
					<span class="ctx-arrow" aria-hidden="true">▸</span>
				</button>
				{#if openSubIdx === i}
					<div class="ctx-menu ctx-submenu" class:flip-left={subFlipLeft} role="menu">
						{#each item.submenu as sub, j (j)}
							{#if sub.separator}
								<div class="ctx-sep" role="separator"></div>
							{:else}
								<button
									class="ctx-item"
									class:danger={sub.danger}
									role="menuitem"
									disabled={sub.disabled}
									style:padding-left={sub.indent ? `${10 + sub.indent * 12}px` : undefined}
									onclick={() => {
										sub.action?.();
										onclose();
									}}
								>
									<span class="ctx-check" aria-hidden="true">{sub.checked ? '✓' : ''}</span>
									<span class="ctx-label">{sub.label}</span>
								</button>
							{/if}
						{/each}
					</div>
				{/if}
			</div>
		{:else}
			<button
				class="ctx-item"
				class:danger={item.danger}
				class:focused={focusedIdx === i}
				role="menuitem"
				disabled={item.disabled}
				onclick={() => {
					item.action?.();
					onclose();
				}}
			>
				<span class="ctx-label">{item.label}</span>
			</button>
		{/if}
	{/each}
</div>
