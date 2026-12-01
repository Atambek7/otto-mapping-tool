import json
from services.ai_attribute_context import attribute_context


def test_large_category_fits_budget_and_never_targets_filled_fields():
    definitions=[{'name':f'Field{i}','required':i<6,'allowedValues':['x'*100]*20} for i in range(228)]
    result=attribute_context(definitions=definitions,existing_values={'field0':'already filled'},source_title='Sofa',
        category='Sofa',image_url='https://example.com/image.jpg',max_input_bytes=32000)
    assert 'Field0' not in result['allowedAttributeNames']
    assert result['allowedAttributeNames'][0]=='Field1'
    assert len(json.dumps(result,ensure_ascii=False,separators=(',',':')).encode())<=24000
    assert result['attributeSchema']


def test_all_filled_returns_no_targets():
    result=attribute_context(definitions=[{'name':'Farbe'}],existing_values={'Farbe':'Rot'},source_title='Sofa',
        category='Sofa',image_url='https://example.com/a.jpg',max_input_bytes=32000)
    assert result['allowedAttributeNames']==[]


def test_attribute_schema_includes_type_and_unit():
    definitions=[
        {'name':'Höhe Füße','type':'FLOAT','unit':'cm','required':False},
        {'name':'Anzahl Sitzflächen','type':'INTEGER','required':True},
        {'name':'Farbe','required':False},
    ]
    result=attribute_context(definitions=definitions,existing_values={},source_title='Sofa',
        category='Sofa',image_url='https://example.com/a.jpg',max_input_bytes=32000)
    by_name={item['name']:item for item in result['attributeSchema']}
    assert by_name['Höhe Füße']['type']=='FLOAT'
    assert by_name['Höhe Füße']['unit']=='cm'
    assert by_name['Anzahl Sitzflächen']['type']=='INTEGER'
    assert 'unit' not in by_name['Anzahl Sitzflächen']
    assert by_name['Farbe']['type']=='STRING'


def test_bullet_points_target_all_five_when_empty_and_only_missing_when_partial():
    from services.categories_repo import BULLET_POINT_ATTR_NAMES
    from services.preparation_service import merge_bullet_points

    defs = [{'name': name, 'type': 'STRING', 'recommended': True} for name in BULLET_POINT_ATTR_NAMES]
    defs.append({'name': 'Farbe', 'type': 'STRING', 'recommended': True})

    # 1. No existing bullets -> all 5 Bullet Point slots are targeted
    ctx_empty = attribute_context(
        definitions=defs,
        existing_values={},
        source_title='Gartensofa Braun Rattan',
        category='Gartensofa',
        image_url='https://example.com/a.jpg',
        max_input_bytes=32000,
        product_description='Wetterfestes Gartensofa aus Rattan, 294 x 294 cm',
    )
    assert all(name in ctx_empty['allowedAttributeNames'] for name in BULLET_POINT_ATTR_NAMES)
    assert ctx_empty['productDescription'].startswith('Wetterfestes Gartensofa')

    # 2. 3 synced bullets exist -> only Bullet Point 4 and Bullet Point 5 are targeted
    ctx_partial = attribute_context(
        definitions=defs,
        existing_values={
            'Bullet Point 1': 'Hergestellt in Europa',
            'Bullet Point 2': 'Material: Rattan',
            'Bullet Point 3': 'Maße: 294 x 294 cm',
        },
        source_title='Gartensofa Braun Rattan',
        category='Gartensofa',
        image_url='https://example.com/a.jpg',
        max_input_bytes=32000,
    )
    assert 'Bullet Point 1' not in ctx_partial['allowedAttributeNames']
    assert 'Bullet Point 2' not in ctx_partial['allowedAttributeNames']
    assert 'Bullet Point 3' not in ctx_partial['allowedAttributeNames']
    assert 'Bullet Point 4' in ctx_partial['allowedAttributeNames']
    assert 'Bullet Point 5' in ctx_partial['allowedAttributeNames']

    # 3. merge_bullet_points preserves existing 1..3 and appends AI 4..5, capped at 5
    merged = merge_bullet_points(
        ['Hergestellt in Europa', 'Material: Rattan', 'Maße: 294 x 294 cm'],
        [
            {'name': 'Bullet Point 4', 'value': 'Farbe: Braun mit Polstern'},
            {'name': 'Bullet Point 5', 'value': 'Ideal für Terrasse und Garten'},
        ],
    )
    assert merged == [
        'Hergestellt in Europa',
        'Material: Rattan',
        'Maße: 294 x 294 cm',
        'Farbe: Braun mit Polstern',
        'Ideal für Terrasse und Garten',
    ]
    assert len(merged) == 5
