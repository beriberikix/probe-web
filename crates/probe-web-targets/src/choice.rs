//! Which flash algorithm to use, when a pack leaves that open.
//!
//! A chip with external flash often comes with one algorithm per board it was designed for,
//! all marked as the default for the same addresses. probe-rs refuses to flash such a region
//! rather than guess, so someone who knows the board has to pick.

use probe_rs_target::{ChipFamily, MemoryRange as _, MemoryRegion};
use std::ops::Range;

/// Default flash algorithms that compete for one range of flash.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AlgorithmChoice {
    /// The flash they all program.
    pub range: Range<u64>,
    /// Their names, in the pack's order.
    pub algorithms: Vec<String>,
}

/// Every choice that has to be made before all of a family's flash can be programmed.
pub fn algorithm_choices(family: &ChipFamily) -> Vec<AlgorithmChoice> {
    let mut choices: Vec<AlgorithmChoice> = Vec::new();
    for chip in &family.variants {
        let algorithms: Vec<_> = chip
            .flash_algorithms
            .iter()
            .filter_map(|name| family.flash_algorithms.iter().find(|a| &a.name == name))
            .collect();
        let range = |i: usize| &algorithms[i].flash_properties.address_range;

        let mut ranges: Vec<Range<u64>> = chip
            .memory_map
            .iter()
            .filter_map(MemoryRegion::as_nvm_region)
            .map(|region| region.range.clone())
            .collect();
        // probe-rs makes a region of its own for an algorithm that no memory covers.
        for i in 0..algorithms.len() {
            if !chip
                .memory_map
                .iter()
                .any(|region| region.address_range().intersects_range(range(i)))
            {
                ranges.push(range(i).clone());
            }
        }

        for flash in ranges {
            let mut names: Vec<String> = Vec::new();
            for (i, algorithm) in algorithms.iter().enumerate() {
                if algorithm.default
                    && range(i).contains_range(&flash)
                    && !names.contains(&algorithm.name)
                {
                    names.push(algorithm.name.clone());
                }
            }
            if names.len() > 1 && !choices.iter().any(|c| c.algorithms == names) {
                choices.push(AlgorithmChoice {
                    range: flash,
                    algorithms: names,
                });
            }
        }
    }
    choices
}

/// Take the `default` mark off the named flash algorithms, in YAML that
/// [`serialize_to_yaml_string`](crate::serialize_to_yaml_string) wrote.
///
/// This edits the text rather than reading the family back. Nothing else in the wasm module
/// parses YAML, and a parser with the whole target schema would nearly double its size.
pub fn drop_defaults(yaml: &str, algorithms: &[String]) -> String {
    let mut out = String::with_capacity(yaml.len());
    let mut in_algorithms = false;
    let mut dropping = false;
    for line in yaml.split_inclusive('\n') {
        let text = line.trim_end();
        if !line.starts_with([' ', '-']) {
            in_algorithms = text == "flash_algorithms:";
        }
        if in_algorithms && let Some(name) = text.strip_prefix("- name: ") {
            // Quoted when the name would otherwise read as a number or the like.
            let name = name.trim_matches(['\'', '"']);
            dropping = algorithms.iter().any(|a| a == name);
        }
        if in_algorithms && dropping && text == "  default: true" {
            continue;
        }
        out.push_str(line);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    /// One chip whose two boards' algorithms compete, plus a non-default one for the same flash.
    fn family() -> ChipFamily {
        // Different code in each, or writing the YAML would merge them.
        let algorithm = |name: &str, default: bool, code: &str| {
            format!(
                "- name: {name}\n  description: d\n  default: {default}\n  instructions: {code}\n  pc_init: 0x1\n  pc_program_page: 0x1\n  pc_erase_sector: 0x1\n  data_section_offset: 0x0\n  flash_properties:\n    address_range:\n      start: 0x8000000\n      end: 0xc000000\n    page_size: 0x100\n    erased_byte_value: 0xff\n    program_page_timeout: 1\n    erase_sector_timeout: 1\n    sectors:\n    - size: 0x1000\n      address: 0x0\n"
            )
        };
        let yaml = format!(
            "name: F\nvariants:\n- name: C\n  cores:\n  - name: main\n    type: armv8m\n    core_access_options: !Arm\n      ap: !v1 0\n  memory_map:\n  - !Ram\n    range:\n      start: 0x20000000\n      end: 0x20010000\n    cores:\n    - main\n  flash_algorithms:\n  - qspi\n  - board\n  - spare\nflash_algorithms:\n{}{}{}",
            algorithm("qspi", true, "AAAA"),
            algorithm("board", true, "AAAB"),
            algorithm("spare", false, "AAAC")
        );
        serde_yaml::from_str(&yaml).unwrap()
    }

    #[test]
    fn competing_defaults_are_a_choice() {
        assert_eq!(
            algorithm_choices(&family()),
            [AlgorithmChoice {
                range: 0x800_0000..0xc00_0000,
                algorithms: vec!["qspi".into(), "board".into()],
            }]
        );
    }

    /// The edit has to leave exactly what clearing the flag on the parsed family would.
    #[test]
    fn dropping_a_default_changes_nothing_else() {
        // 7 is written quoted, and the chip shares its name with an algorithm.
        let mut family = family();
        family.flash_algorithms[0].name = "7".into();
        family.variants[0].flash_algorithms[0] = "7".into();
        family.variants[0].name = "7".into();
        let yaml = crate::serialize_to_yaml_string(&family).unwrap();

        let edited: ChipFamily =
            serde_yaml::from_str(&drop_defaults(&yaml, &["7".to_string()])).unwrap();

        let mut expected: ChipFamily = serde_yaml::from_str(&yaml).unwrap();
        expected.flash_algorithms[0].default = false;
        assert_eq!(
            serde_yaml::to_string(&edited).unwrap(),
            serde_yaml::to_string(&expected).unwrap()
        );
        assert_eq!(algorithm_choices(&edited), []);
        assert_eq!(edited.flash_algorithms.len(), 3);
    }
}
