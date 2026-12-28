package org.goldledger.nativeapp;

import org.junit.Test;
import org.w3c.dom.Element;
import org.w3c.dom.NodeList;

import java.io.File;
import java.util.HashMap;
import java.util.Map;

import javax.xml.parsers.DocumentBuilderFactory;

import static org.junit.Assert.*;

/** Check the explicit text and outline pairs used by the native views in both appearance modes. */
public final class PaletteTest {
    private static double channel(int value) {
        double c = (value & 255) / 255d;
        return c <= .04045 ? c / 12.92 : Math.pow((c + .055) / 1.055, 2.4);
    }

    private static Map<String, Double> palette(String folder) throws Exception {
        Map<String, Double> light = new HashMap<>();
        DocumentBuilderFactory xml = DocumentBuilderFactory.newInstance();
        xml.setFeature("http://apache.org/xml/features/disallow-doctype-decl", true);
        File source = new File("src/main/res/" + folder + "/colors.xml");
        NodeList colors = xml.newDocumentBuilder().parse(source).getElementsByTagName("color");
        for (int i = 0; i < colors.getLength(); i++) {
            Element color = (Element) colors.item(i);
            String raw = color.getTextContent().trim();
            if (!raw.matches("#[0-9a-fA-F]{6}")) continue;
            int rgb = Integer.parseInt(raw.substring(1), 16);
            double y = .2126 * channel(rgb >>> 16) + .7152 * channel(rgb >>> 8) + .0722 * channel(rgb);
            light.put(color.getAttribute("name"), y + .05);
        }
        return light;
    }

    private static void contrast(Map<String, Double> light, String foreground, String surface, double minimum) {
        double a = light.get(foreground), b = light.get(surface);
        double ratio = Math.max(a, b) / Math.min(a, b);
        assertTrue(foreground + " on " + surface + " ratio " + ratio, ratio >= minimum);
    }

    private static void check(String name) throws Exception {
        Map<String, Double> colors = palette(name);
        for (String wall : new String[]{"surface", "paper"}) {
            for (String foreground : new String[]{"ink", "secondary", "primary", "danger"})
                contrast(colors, foreground, wall, 4.5);
            contrast(colors, "outline", wall, 3);
        }
        contrast(colors, "primary", "tinted", 4.5);
        contrast(colors, "on_primary", "primary", 4.5);
        contrast(colors, "on_tinted", "tinted", 4.5);
        contrast(colors, "caution", "caution_surface", 4.5);
        contrast(colors, "danger", "danger_surface", 4.5);
        contrast(colors, "on_danger", "danger", 4.5);
    }

    @Test public void lightAppearance() throws Exception { check("values"); }
    @Test public void darkAppearance() throws Exception { check("values-night"); }
}
