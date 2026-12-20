.PHONY: access-review install start check-setup walkthrough ui-practice waymark waymark-open voice-check voice-natural voice-mac
install start:
	./install $(ARGS)
check-setup:
	./install --check
access-review:
	node scripts/walkthrough.ts --access-review
walkthrough:
	./rig mac --build-only
	node scripts/walkthrough.ts --record
ui-practice:
	./rig mac --build-only
	node scripts/walkthrough.ts --practice
waymark:
	node scripts/waymark.ts --run
waymark-open:
	node scripts/waymark.ts --open
voice-natural:
	node scripts/natural-voice.ts --install
voice-check:
	node scripts/waymark.ts --voice
voice-mac:
	node scripts/waymark.ts --voice-mac
