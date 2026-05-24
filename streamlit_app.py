from pathlib import Path

import streamlit as st
import streamlit.components.v1 as components


ROOT = Path(__file__).parent


def inline_asset(name: str) -> str:
    return (ROOT / name).read_text(encoding="utf-8")


html = inline_asset("index.html")
html = html.replace('<link rel="stylesheet" href="styles.css">', f"<style>{inline_asset('styles.css')}</style>")
html = html.replace('<script src="app.js"></script>', f"<script>{inline_asset('app.js')}</script>")

st.set_page_config(page_title="Rhythm to MIDI", layout="wide")
components.html(html, height=1250, scrolling=True)
